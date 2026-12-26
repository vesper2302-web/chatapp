using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

/// 主窗口：一整块网页，外面只剩一条同色的标题栏。关掉只是收进托盘。
class MainWindow : Form
{
    readonly Shell shell;
    WebView2 web;
    bool ready, broken, moved;
    string at;                                  // 正在看的主机地址
    readonly List<string> later = new List<string>();
    FormBorderStyle oldBorder; Rectangle oldBounds; FormWindowState oldState; bool full;

    public MainWindow(Shell shell)
    {
        this.shell = shell;
        AutoScaleMode = AutoScaleMode.None;
        Text = "曲水"; Icon = shell.Icon(256); BackColor = shell.Canvas; StartPosition = FormStartPosition.Manual; KeyPreview = true;
        Place();
    }

    double Zoom { get { return (IsHandleCreated ? Native.GetDpiForWindow(Handle) : Native.GetDpiForSystem()) / 96.0; } }

    void Place()
    {
        double z = Native.GetDpiForSystem() / 96.0;
        MinimumSize = new Size((int)(380 * z), (int)(540 * z));
        var k = shell.Keep; Rectangle r;
        if (k.TryGetValue("bounds", out string_) && Parse(string_, out r) && Screen.AllScreens.Any(s => { var c = Rectangle.Intersect(s.WorkingArea, r); return c.Width > 160 && c.Height > 120; })) Bounds = r;
        else
        {
            var a = Screen.PrimaryScreen.WorkingArea; int w = Math.Min((int)(1240 * z), (int)(a.Width * .94)), h = Math.Min((int)(850 * z), (int)(a.Height * .92));
            Bounds = new Rectangle(a.X + (a.Width - w) / 2, a.Y + (a.Height - h) / 2, w, h);
        }
        if (k.TryGetValue("max", out string_) && string_ == "1") WindowState = FormWindowState.Maximized;
    }
    string string_;

    static bool Parse(string s, out Rectangle r)
    {
        var p = s.Split(','); int x, y, w, h; r = Rectangle.Empty;
        if (p.Length != 4 || !int.TryParse(p[0], out x) || !int.TryParse(p[1], out y) || !int.TryParse(p[2], out w) || !int.TryParse(p[3], out h) || w < 200 || h < 200) return false;
        r = new Rectangle(x, y, w, h); return true;
    }

    void Remember()
    {
        if (full || !IsHandleCreated) return;
        var r = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        shell.Keep["bounds"] = string.Format("{0},{1},{2},{3}", r.X, r.Y, r.Width, r.Height);
        shell.Keep["max"] = WindowState == FormWindowState.Maximized ? "1" : "0";
        shell.Save();
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        Native.Bare(Handle); Native.Caption(Handle, shell.Canvas, shell.Dark);
        if (web == null) Open();
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x02E0)                    // 拖到另一块缩放不同的屏幕
        {
            var r = (Native.Rect)System.Runtime.InteropServices.Marshal.PtrToStructure(m.LParam, typeof(Native.Rect));
            int dpi = (int)((long)m.WParam & 0xFFFF); MinimumSize = new Size(380 * dpi / 96, 540 * dpi / 96);
            Native.SetWindowPos(Handle, IntPtr.Zero, r.L, r.T, r.R - r.L, r.B - r.T, 0x14);
            m.Result = IntPtr.Zero; return;
        }
        base.WndProc(ref m);
    }

    // ---- 网页
    async void Open()
    {
        try
        {
            web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = shell.Canvas, AllowExternalDrop = true };
            Controls.Add(web);
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(shell.Data, "webview"), new CoreWebView2EnvironmentOptions { Language = "zh-CN" });
            await web.EnsureCoreWebView2Async(env);
        }
        catch (Exception e) { if (!IsDisposed) { shell.Log("窗口组件没有打开：" + e); shell.On(shell.NoWebView); } return; }
        var c = web.CoreWebView2; var s = c.Settings;
        s.AreDevToolsEnabled = shell.Dev; s.IsStatusBarEnabled = false; s.IsSwipeNavigationEnabled = false; s.IsPinchZoomEnabled = false;
        s.IsPasswordAutosaveEnabled = false; s.IsGeneralAutofillEnabled = false;
        c.PermissionRequested += (o, e) => { if (Mine(e.Uri) && (e.PermissionKind == CoreWebView2PermissionKind.Microphone || e.PermissionKind == CoreWebView2PermissionKind.ClipboardRead)) { e.State = CoreWebView2PermissionState.Allow; e.Handled = true; } };
        c.NewWindowRequested += (o, e) => { e.Handled = true; Shell.Browse(e.Uri); };
        c.NavigationStarting += (o, e) => { if (!Mine(e.Uri) && !e.Uri.StartsWith("data:") && !e.Uri.StartsWith("about:")) { e.Cancel = true; Shell.Browse(e.Uri); } };
        c.NavigationCompleted += (o, e) => { if (!e.IsSuccess && !broken && Mine(at) && e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) { at = null; var t = new Timer { Interval = 800 }; t.Tick += (x, y) => { t.Dispose(); Go(); }; t.Start(); } };
        c.ContextMenuRequested += Menu_;
        c.WebMessageReceived += Hear;
        c.ContainsFullScreenElementChanged += (o, e) => Full(c.ContainsFullScreenElement);
        c.ProcessFailed += (o, e) =>
        {
            shell.Log("网页进程出错：" + e.ProcessFailedKind);
            if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) BeginInvoke(new Action(() => { Controls.Remove(web); web.Dispose(); web = null; ready = false; at = null; Open(); }));
            else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive) try { c.Reload(); } catch (InvalidOperationException) { }
        };
        double z; string v; if (shell.Keep.TryGetValue("zoom", out v) && double.TryParse(v, NumberStyles.Float, CultureInfo.InvariantCulture, out z) && z > .4 && z < 4) web.ZoomFactor = z;
        web.ZoomFactorChanged += (o, e) => { shell.Keep["zoom"] = web.ZoomFactor.ToString("0.###", CultureInfo.InvariantCulture); shell.Save(); };
        ready = true; Go();
    }

    bool Mine(string uri) { return shell.Hub.Url != null && uri != null && (uri == shell.Hub.Url || uri.StartsWith(shell.Hub.Url + "/")); }

    /// 主机好了就打开它；主机只是重启过的话，网页自己会接上。
    public void Go()
    {
        if (!ready || IsDisposed) return;
        if (shell.Trouble != null) { Fail(shell.Trouble); return; }
        string u = shell.Hub.Url; if (u == null || at == u && !broken) return;
        broken = false; at = u; web.CoreWebView2.Navigate(u + "/");
    }

    void Fail(string why)
    {
        broken = true; at = null; bool d = shell.Dark;
        web.CoreWebView2.NavigateToString("<!doctype html><meta charset=utf-8><style>body{margin:0;height:100vh;display:grid;place-content:center;justify-items:center;gap:10px;font:15px/1.7 'Segoe UI Variable Text','Microsoft YaHei UI',sans-serif;background:" + ColorTranslator.ToHtml(shell.Canvas) + ";color:" + (d ? "#e4ebe8" : "#1b2623") + "}b{font-size:17px}p{margin:0;opacity:.7}div{display:flex;gap:10px;margin-top:14px}button{font:inherit;height:42px;padding:0 20px;border:0;border-radius:14px;background:" + (d ? "#9acbb9;color:#0e1613" : "#2f6a5b;color:#fff") + "}button+button{background:" + (d ? "#1b2421;color:#e4ebe8" : "#fff;color:#1b2623") + "}pre{max-width:76vw;max-height:34vh;overflow:auto;margin:18px 0 0;font:12px/1.6 Consolas,monospace;opacity:.6;white-space:pre-wrap}</style><b>主机没能启动</b><p>聊天和文件都还在，再试一次通常就好。</p><div><button onclick=\"chrome.webview.postMessage({t:'retry'})\">再试一次</button><button onclick=\"chrome.webview.postMessage({t:'logs'})\">看看日志</button></div><pre>" + System.Net.WebUtility.HtmlEncode(why) + "</pre>");
    }

    /// 右键菜单只在能编辑、选中了文字或链接时出现，去掉浏览器味道的那些。
    void Menu_(object o, CoreWebView2ContextMenuRequestedEventArgs e)
    {
        var t = e.ContextMenuTarget; string[] keep = { "undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "copyLinkLocation", "emoji", "spellcheck", "addToDictionary" };
        if (!t.IsEditable && !t.HasSelection && !t.HasLinkUri) { e.Handled = true; return; }
        for (int i = e.MenuItems.Count - 1; i >= 0; i--)
        {
            var m = e.MenuItems[i]; bool line = m.Kind == CoreWebView2ContextMenuItemKind.Separator;
            if (!line && Array.IndexOf(keep, m.Name) < 0 && m.CommandId < 41000 || line && (i == e.MenuItems.Count - 1 || i == 0)) e.MenuItems.RemoveAt(i);
        }
        while (e.MenuItems.Count > 0 && e.MenuItems[0].Kind == CoreWebView2ContextMenuItemKind.Separator) e.MenuItems.RemoveAt(0);
        if (e.MenuItems.Count == 0) e.Handled = true;
    }

    void Hear(object o, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!Mine(e.Source) && !broken) return;
        string j = e.WebMessageAsJson, t = Json.Get(j, "t");
        if (t == "look") shell.Look(Json.Get(j, "dark") == "true", Json.Get(j, "color"));
        else if (t == "note") shell.Notify(Json.Get(j, "title"), Json.Get(j, "text"), Json.Get(j, "conv"));
        else if (t == "ready") { moved = true; foreach (var m in later) web.CoreWebView2.PostWebMessageAsJson(m); later.Clear(); }
        else if (t == "retry") shell.Retry();
        else if (t == "logs") shell.OpenLogs();
    }

    public void Post(string json) { if (moved && web != null && web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(json); else later.Add(json); }

    public void Paint_() { BackColor = shell.Canvas; if (web != null) web.DefaultBackgroundColor = shell.Canvas; if (IsHandleCreated) Native.Caption(Handle, shell.Canvas, shell.Dark); }

    /// 网页里的视频要全屏时，窗口跟着铺满。
    void Full(bool on)
    {
        if (on == full) return;
        if (on)
        {
            oldBorder = FormBorderStyle; oldState = WindowState; oldBounds = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds; full = true;
            WindowState = FormWindowState.Normal; FormBorderStyle = FormBorderStyle.None; Bounds = Screen.FromControl(this).Bounds;
        }
        else { FormBorderStyle = oldBorder; Bounds = oldBounds; WindowState = oldState; full = false; Native.Bare(Handle); Native.Caption(Handle, shell.Canvas, shell.Dark); }
    }

    // ---- 显示和收起
    public void Present()
    {
        bool was = Visible;
        if (web != null) web.Visible = true;
        if (!was) Show();
        if (WindowState == FormWindowState.Minimized) WindowState = shell.Keep.ContainsKey("max") && shell.Keep["max"] == "1" ? FormWindowState.Maximized : FormWindowState.Normal;
        Activate(); Native.SetForegroundWindow(Handle);
        if (web != null && web.CoreWebView2 != null) { web.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Normal; web.Focus(); }
        if (!was) Post("{\"t\":\"wake\"}");
    }

    protected override void OnActivated(EventArgs e) { base.OnActivated(e); if (web != null && web.CoreWebView2 != null) web.Focus(); }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        Remember();
        if (e.CloseReason != CloseReason.WindowsShutDown && !shell.Leaving)
        {
            e.Cancel = true; if (web != null) web.Visible = false;       // 窗口藏起来时控件不会自己告诉网页，要说一声
            Hide();
            if (web != null && web.CoreWebView2 != null) web.CoreWebView2.MemoryUsageTargetLevel = CoreWebView2MemoryUsageTargetLevel.Low;
            shell.Hidden();
        }
        base.OnFormClosing(e);
    }
}

/// 只读一层的 JSON，够用了。
static class Json
{
    public static string Get(string j, string k)
    {
        var m = Regex.Match(j, "\"" + k + "\"\\s*:\\s*(?:\"((?:[^\"\\\\]|\\\\.)*)\"|([\\w.+-]+))");
        if (!m.Success) return "";
        if (m.Groups[2].Success) return m.Groups[2].Value;
        return Regex.Replace(m.Groups[1].Value, "\\\\(u([0-9a-fA-F]{4})|.)", x =>
        {
            if (x.Groups[2].Success) return ((char)int.Parse(x.Groups[2].Value, NumberStyles.HexNumber)).ToString();
            char c = x.Groups[1].Value[0]; return c == 'n' ? "\n" : c == 't' ? "\t" : c == 'r' || c == 'b' || c == 'f' ? "" : c.ToString();
        });
    }
    public static string Quote(string s) { return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\n", " ").Replace("\r", "") + "\""; }
}
