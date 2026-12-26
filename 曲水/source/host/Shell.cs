using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("曲水")]
[assembly: AssemblyProduct("曲水")]

/// 入口：只开一个；先看看有没有随更新带来的新外壳，再把托盘和主机跑起来。
static class Program
{
    public static readonly string Home = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string Bin = Path.Combine(Home, "bin");

    [STAThread]
    static void Main(string[] args)
    {
        AppDomain.CurrentDomain.AssemblyResolve += (o, e) =>
        {
            string f = Path.Combine(Bin, new AssemblyName(e.Name).Name + ".dll");
            return File.Exists(f) ? Assembly.UnsafeLoadFrom(f) : null;       // 压缩包从网上传来时，文件都带着“来自网络”的标记，LoadFrom 会拒绝
        };
        string key = "Local\\Qushui-" + BitConverter.ToString(MD5.Create().ComputeHash(Encoding.UTF8.GetBytes(Home.ToLowerInvariant()))).Replace("-", "").Substring(0, 12);
        bool first;
        using (var one = new Mutex(true, key, out first))
        using (var show = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-show"))
        using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-quit"))
        {
            bool bye = args.Contains("--quit");
            if (!first)
            {
                Native.AllowSetForegroundWindow(-1);
                (bye ? quit : show).Set();
                if (bye) try { one.WaitOne(12000); } catch (AbandonedMutexException) { }
                return;
            }
            if (bye) return;
            if (Renew(args)) return;
            string no = Lacks();
            if (no != null) { Application.EnableVisualStyles(); MessageBox.Show(no, "曲水", MessageBoxButtons.OK, MessageBoxIcon.Information); return; }
            Run(args.Contains("--hidden"), show, quit);
            one.ReleaseMutex();
        }
    }

    /// 在压缩包里直接双击，或者放在不让写的地方：说清楚怎么办，不要一声不响地退出。
    static string Lacks()
    {
        string own = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Qushui");
        if (!File.Exists(Path.Combine(Home, "runtime", "pythonw.exe")) || !File.Exists(Path.Combine(Bin, "Microsoft.Web.WebView2.WinForms.dll")))
            return "曲水要和 app、bin、runtime 这几个文件夹放在一起才能打开。\n\n如果是在压缩包里直接双击的，先把压缩包整个解压出来，再打开解压后的 Qushui。";
        string data = Environment.GetEnvironmentVariable("QUSHUI_DATA") ?? Path.Combine(Home, "data"), t = Path.Combine(data, "~try");
        try { Directory.CreateDirectory(data); File.WriteAllText(t, ""); File.Delete(t); return null; }
        catch (UnauthorizedAccessException) { }
        catch (IOException) { }
        return "曲水没法在这里保存聊天记录：\n" + data + "\n\n把整个文件夹移到自己的目录里再打开，比如 " + own;
    }

    /// 更新包里带了新的外壳（app\host\）：先把自己挪开，换上新的再启动它。
    static bool Renew(string[] args)
    {
        string from = Path.Combine(Home, "app", "host"), me = Assembly.GetExecutingAssembly().Location, old = me + ".old";
        try
        {
            if (File.Exists(old)) File.Delete(old);
            if (!Directory.Exists(from)) return false;
            foreach (string f in Directory.GetFiles(from, "*.dll"))
            {
                string to = Path.Combine(Bin, Path.GetFileName(f));
                if (!Same(f, to)) { Directory.CreateDirectory(Bin); File.Copy(f, to, true); }
            }
            string next = Path.Combine(from, "Qushui.exe");
            if (!File.Exists(next) || Same(next, me)) return false;
            File.Move(me, old);
            try { File.Copy(next, me); } catch (IOException) { File.Move(old, me); return false; }
        }
        catch (IOException) { return false; }
        catch (UnauthorizedAccessException) { return false; }
        // 新的要等这一个让出位置
        Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 2 127.0.0.1 >nul & start \"\" \"" + me + "\" " + string.Join(" ", args)) { CreateNoWindow = true, UseShellExecute = false });
        return true;
    }

    static bool Same(string a, string b)
    {
        if (!File.Exists(b) || new FileInfo(a).Length != new FileInfo(b).Length) return false;
        using (var h = SHA256.Create()) return h.ComputeHash(File.ReadAllBytes(a)).SequenceEqual(h.ComputeHash(File.ReadAllBytes(b)));
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Run(bool hidden, EventWaitHandle show, EventWaitHandle quit)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Microsoft.Web.WebView2.Core.CoreWebView2Environment.SetLoaderDllFolderPath(Bin);
        Shell shell = null;                     // 出了意外记下来，不弹系统的报错框
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (o, e) => { if (shell != null) shell.Log("意外：" + e.Exception); };
        shell = new Shell(Home, Bin, hidden, show, quit);
        Application.Run(shell);
    }
}

/// 托盘、窗口和主机之间的总管。
class Shell : ApplicationContext
{
    public readonly string Home, Bin, Data;
    public readonly Dictionary<string, string> Keep = new Dictionary<string, string>();
    public readonly bool Dev = Environment.GetEnvironmentVariable("QUSHUI_DEV") == "1";
    public readonly Hub Hub;
    public string Trouble;
    public bool Leaving, Dark;
    public Color Canvas;
    readonly Control ui = new Control();
    readonly NotifyIcon tray;
    MainWindow win;
    string noteConv;

    public Shell(string home, string bin, bool hidden, EventWaitHandle show, EventWaitHandle quit)
    {
        Home = home; Bin = bin; Data = Environment.GetEnvironmentVariable("QUSHUI_DATA") ?? Path.Combine(home, "data");
        Directory.CreateDirectory(Data);
        var h = ui.Handle;                                      // 让别的线程能回到界面线程
        Load_();
        Environment.SetEnvironmentVariable("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", string.Format("FF{0:X2}{1:X2}{2:X2}", Canvas.R, Canvas.G, Canvas.B));

        Hub = new Hub(home, Data);
        Hub.Up += u => On(() => { Trouble = null; if (win != null) win.Go(); });
        Hub.Broken += t => On(() => { Trouble = t.Length > 0 ? t : "没有留下记录"; if (win != null) win.Go(); else Notify("曲水", "主机没能启动，点这里看看", ""); });
        Hub.Say += t => On(() => Notify("曲水", t, ""));
        Hub.Over += () => On(Leave);

        var menu = Menu();
        tray = new NotifyIcon { Icon = Icon(SystemInformation.SmallIconSize.Width), Text = "曲水", ContextMenuStrip = menu, Visible = true };
        tray.MouseClick += (o, e) => { if (e.Button == MouseButtons.Left) ShowWindow(); };
        tray.BalloonTipClicked += (o, e) => { ShowWindow(); if (!string.IsNullOrEmpty(noteConv)) win.Post("{\"t\":\"open\",\"conv\":" + Json.Quote(noteConv) + "}"); };

        Wait(show, () => ShowWindow()); Wait(quit, Leave);
        SystemEvents.SessionEnded += (o, e) => { Leaving = true; Hub.Quit(); };       // 不用 SessionEnding：关机还可能被别的程序取消
        SystemEvents.PowerModeChanged += (o, e) => { if (e.Mode == PowerModes.Resume) On(() => { if (win != null) win.Post("{\"t\":\"wake\"}"); }); };
        Hub.Start();
        if (!hidden) ShowWindow();
    }

    ContextMenuStrip Menu()
    {
        var auto = new ToolStripMenuItem("开机自动启动", null, (o, e) => { SetAuto(!IsAuto()); });
        var menu = new ContextMenuStrip { Renderer = new Skin(this), ShowImageMargin = false, ShowCheckMargin = false, Font = new Font("Microsoft YaHei UI", 9.5f), DropShadowEnabled = true };
        var open = new ToolStripMenuItem("打开曲水", null, (o, e) => ShowWindow()) { Font = new Font(menu.Font, FontStyle.Bold) };
        menu.Items.AddRange(new ToolStripItem[] { open, new ToolStripMenuItem("手机和平板怎么连", null, (o, e) => { ShowWindow(); win.Post("{\"t\":\"phone\"}"); }), new ToolStripMenuItem("设置", null, (o, e) => { ShowWindow(); win.Post("{\"t\":\"settings\"}"); }), new ToolStripSeparator(), auto, new ToolStripMenuItem("重新启动主机", null, (o, e) => ThreadPool.QueueUserWorkItem(x => Hub.Restart())), new ToolStripSeparator(), new ToolStripMenuItem("退出", null, (o, e) => Leave()) });
        int s = (int)Math.Round(Native.GetDpiForSystem() / 96.0 * 8);
        foreach (ToolStripItem i in menu.Items) if (!(i is ToolStripSeparator)) i.Padding = new Padding(s, s - 2, s * 2, s - 2);
        menu.Items[0].Margin = new Padding(0, s - 3, 0, 0); menu.Items[menu.Items.Count - 1].Margin = new Padding(0, 0, 0, s - 3);
        menu.MinimumSize = new Size(menu.Items.Cast<ToolStripItem>().Max(i => i is ToolStripSeparator ? 0 : i.GetPreferredSize(Size.Empty).Width), 0);     // 系统算宽度时漏了内边距
        menu.Opening += (o, e) => auto.Checked = IsAuto();
        menu.HandleCreated += (o, e) => Native.Round(menu.Handle);
        return menu;
    }

    public void On(Action a) { try { ui.BeginInvoke(a); } catch (InvalidOperationException) { } }
    void Wait(EventWaitHandle h, Action a) { new Thread(() => { try { while (true) { h.WaitOne(); On(a); } } catch (ObjectDisposedException) { } }) { IsBackground = true }.Start(); }

    public void ShowWindow()
    {
        if (Leaving) return;
        if (win == null || win.IsDisposed) win = new MainWindow(this);
        win.Present();
    }

    /// 第一次关窗时说明一句它去了哪里。
    public void Hidden() { if (Keep.ContainsKey("told")) return; Keep["told"] = "1"; Save(); Notify("曲水收在这里", "手机和平板照样能连。要完全退出，在图标上点右键。", ""); }

    public void Notify(string title, string text, string conv)
    {
        noteConv = conv; text = text.Length > 200 ? text.Substring(0, 200) + "…" : text;
        tray.ShowBalloonTip(6000, title.Length > 60 ? title.Substring(0, 60) : title.Length == 0 ? "曲水" : title, text.Length == 0 ? " " : text, ToolTipIcon.None);
    }

    public void Retry() { Trouble = null; Hub.Retry(); }
    public void OpenLogs() { Directory.CreateDirectory(Hub.Logs); Process.Start("explorer.exe", "\"" + Hub.Logs + "\""); }
    public void Log(string s) { try { Directory.CreateDirectory(Hub.Logs); File.AppendAllText(Path.Combine(Hub.Logs, "window.log"), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + s + "\r\n", Encoding.UTF8); } catch (IOException) { } }

    /// 没有 WebView2 时，用浏览器的应用窗口顶上。
    public void NoWebView()
    {
        var w = win; win = null; if (w != null) { Leaving = true; w.Close(); Leaving = false; }
        if (Hub.Url == null) { var t = new System.Windows.Forms.Timer { Interval = 400 }; t.Tick += (o, e) => { if (Hub.Url != null) { t.Dispose(); NoWebView(); } }; t.Start(); return; }
        try { Process.Start("msedge.exe", "--app=" + Hub.Url + "/"); } catch (System.ComponentModel.Win32Exception) { Browse(Hub.Url + "/"); }
    }

    public static void Browse(string u)
    {
        if (u == null || !(u.StartsWith("https://") || u.StartsWith("http://") || u.StartsWith("mailto:"))) return;
        try { Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); } catch (System.ComponentModel.Win32Exception) { }
    }

    public void Leave()
    {
        if (Leaving) return; Leaving = true;
        tray.Visible = false; if (win != null && !win.IsDisposed) win.Close();
        var t = new Thread(() => { Hub.Quit(); On(ExitThread); }) { IsBackground = true }; t.Start();
    }

    protected override void Dispose(bool d) { if (d) { tray.Dispose(); ui.Dispose(); } base.Dispose(d); }

    // ---- 深浅
    void Load_()
    {
        try { foreach (string l in File.ReadAllLines(Path.Combine(Data, "window.ini"))) { int k = l.IndexOf('='); if (k > 0) Keep[l.Substring(0, k)] = l.Substring(k + 1); } } catch (IOException) { }
        string v;
        if (Keep.TryGetValue("dark", out v)) Dark = v == "1";
        else using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")) Dark = k != null && k.GetValue("AppsUseLightTheme") is int && (int)k.GetValue("AppsUseLightTheme") == 0;
        Canvas = Dark ? Color.FromArgb(0x0b, 0x11, 0x0f) : Color.FromArgb(0xdf, 0xe9, 0xe5);
    }
    public void Save() { try { File.WriteAllLines(Path.Combine(Data, "window.ini"), Keep.Select(k => k.Key + "=" + k.Value)); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
    public void Look(bool dark, string color)
    {
        try { Canvas = ColorTranslator.FromHtml(color); } catch (Exception) { return; }
        Dark = dark; Keep["dark"] = dark ? "1" : "0"; Save(); if (win != null) win.Paint_();
    }
    public Icon Icon(int n) { using (var s = Assembly.GetExecutingAssembly().GetManifestResourceStream("qushui.ico")) return new Icon(s, n, n); }

    // ---- 开机自启，和设置里那个开关是同一处
    static readonly string RunName = Environment.GetEnvironmentVariable("QUSHUI_RUN_NAME") ?? "Qushui";
    const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    string Exe { get { return Path.Combine(Home, "Qushui.exe"); } }
    bool IsAuto() { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) { var v = k == null ? null : k.GetValue(RunName) as string; return v != null && v.ToLowerInvariant().Contains(Exe.ToLowerInvariant()); } }
    void SetAuto(bool on) { using (var k = Registry.CurrentUser.CreateSubKey(RunKey)) { if (on) k.SetValue(RunName, "\"" + Exe + "\" --hidden"); else k.DeleteValue(RunName, false); } }
}

/// 托盘菜单的样子，跟着界面的深浅走。
class Skin : ToolStripRenderer
{
    readonly Shell s;
    public Skin(Shell s) { this.s = s; }
    Color Back { get { return s.Dark ? Color.FromArgb(0x1b, 0x24, 0x21) : Color.White; } }
    Color Ink { get { return s.Dark ? Color.FromArgb(0xe4, 0xeb, 0xe8) : Color.FromArgb(0x1b, 0x26, 0x23); } }
    Color Hover { get { return s.Dark ? Color.FromArgb(0x2a, 0x36, 0x32) : Color.FromArgb(0xee, 0xf2, 0xf0); } }
    Color Jade { get { return s.Dark ? Color.FromArgb(0x9a, 0xcb, 0xb9) : Color.FromArgb(0x2f, 0x6a, 0x5b); } }
    static float Z { get { return Native.GetDpiForSystem() / 96f; } }

    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) { using (var b = new SolidBrush(Back)) e.Graphics.FillRectangle(b, e.AffectedBounds); }
    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e) { }
    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
    {
        var g = e.Graphics; g.SmoothingMode = SmoothingMode.AntiAlias; var r = new RectangleF(5 * Z, 1, e.Item.Width - 10 * Z - 1, e.Item.Height - 3);
        if (e.Item.Selected && e.Item.Enabled) using (var b = new SolidBrush(Hover)) using (var p = Path_(r, 7 * Z)) g.FillPath(b, p);
        var m = e.Item as ToolStripMenuItem;
        if (m != null && m.Checked) using (var pen = new Pen(Jade, 1.7f * Z) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
        {
            float x = e.Item.Width - 27 * Z, y = e.Item.Height / 2f; g.DrawLines(pen, new[] { new PointF(x, y), new PointF(x + 4 * Z, y + 4 * Z), new PointF(x + 12 * Z, y - 5 * Z) });
        }
    }
    static GraphicsPath Path_(RectangleF r, float d) { d *= 2; var p = new GraphicsPath(); p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90); p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90); p.CloseFigure(); return p; }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) { e.TextColor = Ink; e.TextRectangle = new Rectangle((int)(17 * Z), 0, e.Item.Width - (int)(20 * Z), e.Item.Height - 1); e.TextFormat |= TextFormatFlags.VerticalCenter; base.OnRenderItemText(e); }
    protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e) { using (var p = new Pen(Hover)) e.Graphics.DrawLine(p, 15 * Z, e.Item.Height / 2, e.ToolStrip.Width - 17 * Z, e.Item.Height / 2); }
    protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e) { }
}
