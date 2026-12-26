using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

/// 看护主机：拉起、断了再拉、换新版、新版起不来就换回。全程在自己的线程上。
class Hub
{
    const int Again = 75, Other = 3;
    readonly string home, data;
    readonly IntPtr job = Native.Job();
    readonly ManualResetEvent retry = new ManualResetEvent(false);
    readonly object gate = new object();
    Process proc;
    volatile bool quitting;
    Thread thread;

    public string Url { get; private set; }
    public event Action<string> Up;             // 可以连了
    public event Action<string> Broken;         // 反复起不来
    public event Action<string> Say;            // 值得告诉人的事
    public event Action Over;                   // 主机自己要求退出

    public Hub(string home, string data) { this.home = home; this.data = data; }

    string App { get { return Path.Combine(home, "app"); } }
    string Fresh { get { return Path.Combine(home, "app.new"); } }
    string Old { get { return Path.Combine(home, "app.old"); } }
    string Note { get { return Path.Combine(home, "update.json"); } }

    public void Start()
    {
        thread = new Thread(Loop) { IsBackground = true, Name = "hub" };
        thread.Start();
    }

    public void Retry() { retry.Set(); }

    void Loop()
    {
        int fails = 0;
        while (!quitting)
        {
            bool trial = Swap();
            var t0 = DateTime.UtcNow;
            bool up;
            int code = Run(out up);
            if (quitting) return;
            if (code == Other) { Attach(); continue; }
            if (code == Again) { fails = 0; continue; }
            if (code == 0 && up) { if (Over != null) Over(); return; }
            if (trial && !up) { Back(); continue; }
            Log("主机退出，代码 " + code);
            if ((DateTime.UtcNow - t0).TotalSeconds > 60) fails = 0;
            if (++fails >= 4)
            {
                Url = null; retry.Reset();
                if (Broken != null) Broken(Tail());
                retry.WaitOne(); fails = 0; continue;
            }
            Nap(fails * 700);
        }
    }

    void Nap(int ms) { for (int i = 0; i < ms && !quitting; i += 50) Thread.Sleep(50); }

    // ---- 跑一次，直到它退出
    int Run(out bool up)
    {
        up = false;
        var i = new ProcessStartInfo(Path.Combine(home, "runtime", "pythonw.exe"), "-E -s -X utf8 -m hub") { WorkingDirectory = App, UseShellExecute = false, CreateNoWindow = true };
        i.EnvironmentVariables["QUSHUI_DATA"] = data;
        Process p;
        try { p = Process.Start(i); } catch (Exception e) { Log(e.Message); return 1; }
        lock (gate) proc = p;
        Native.AssignProcessToJobObject(job, p.Handle);
        var t0 = DateTime.UtcNow;
        while (!p.HasExited)
        {
            string u = Find(p.Id);
            if (u != null) { up = true; break; }
            if ((DateTime.UtcNow - t0).TotalSeconds > 60) { Log("主机一分钟没有应答"); Kill(p); break; }
            Thread.Sleep(50);
            if (quitting) break;
        }
        if (up)
        {
            try { if (!Directory.Exists(Fresh)) File.Delete(Note); } catch (IOException) { } catch (UnauthorizedAccessException) { }       // 还有一份等着换的，就留着
            if (Up != null) Up(Url);
        }
        p.WaitForExit();
        lock (gate) proc = null;
        return p.ExitCode;
    }

    /// 同一份数据已经有主机在跑：直接用它的，它停了再接手。
    void Attach()
    {
        string u = Find(0);
        if (u == null) { Nap(500); return; }
        if (Up != null) Up(u);
        while (!quitting && Find(0) != null) Nap(2000);
    }

    /// 主机把端口写在文件里。认一认是不是它。
    string Find(int pid)
    {
        try
        {
            string u = "http://127.0.0.1:" + int.Parse(File.ReadAllText(Path.Combine(data, "port")).Trim());
            Match m = Regex.Match(Get(u + "/api/ping", "GET", 2000), "\"pid\": ?(\\d+)");
            if (m.Success && (pid == 0 || m.Groups[1].Value == pid.ToString())) { Url = u; return u; }
        }
        catch (IOException) { } catch (UnauthorizedAccessException) { } catch (FormatException) { } catch (WebException) { }
        return null;
    }

    static string Get(string url, string method, int ms)
    {
        var q = (HttpWebRequest)WebRequest.Create(url);
        q.Proxy = null; q.Method = method; q.Timeout = q.ReadWriteTimeout = ms; q.KeepAlive = false;
        if (method == "POST") q.ContentLength = 0;
        using (var r = q.GetResponse()) using (var s = new StreamReader(r.GetResponseStream(), Encoding.UTF8)) return s.ReadToEnd();
    }

    // ---- 换新版
    bool Swap()
    {
        try
        {
            if (!Directory.Exists(App) && Directory.Exists(Old)) Move(Old, App);        // 上次换到一半断了电
            if (!Directory.Exists(Fresh)) return File.Exists(Note) && Directory.Exists(Old);       // 换好了，还没跑起来过就断了电：仍算试用
            if (!File.Exists(Note)) { Wipe(Fresh); return false; }                      // 没解完的
            Wipe(Old);
            if (!Move(App, Old)) { if (Say != null) Say("新版本这次没能换上，下次启动时再试"); return false; }
            if (!Move(Fresh, App)) { Move(Old, App); return false; }
            Log("换上了新版");
            return true;
        }
        catch (Exception e) { Log("换新版出错：" + e.Message); return false; }
    }

    void Back()
    {
        string bad = Path.Combine(home, "app.bad");
        Log("新版没有起来，换回原来的\r\n" + Tail());
        Wipe(bad);
        if (Directory.Exists(Old) && Move(App, bad)) Move(Old, App);
        try { File.Delete(Note); } catch (IOException) { }
        Wipe(bad);
        if (Say != null) Say("新版本没有启动成功，已经换回原来的");
    }

    static bool Move(string a, string b)
    {
        for (int i = 0; i < 40; i++)
        {
            try { Directory.Move(a, b); return true; } catch (IOException) { } catch (UnauthorizedAccessException) { }
            Thread.Sleep(250);
        }
        return false;
    }

    /// 只会用在安装目录里的 app.new / app.old / app.bad 上。
    void Wipe(string d)
    {
        if (Path.GetDirectoryName(d) != home.TrimEnd('\\') || !Path.GetFileName(d).StartsWith("app.")) return;
        for (int i = 0; i < 8 && Directory.Exists(d); i++)
        {
            try { Directory.Delete(d, true); return; } catch (IOException) { } catch (UnauthorizedAccessException) { }
            Thread.Sleep(200);
        }
    }

    // ---- 停
    public void Restart() { Ask("restart"); }

    void Ask(string what) { try { if (Url != null) Get(Url + "/api/host/" + what, "POST", 3000); } catch (WebException) { } }

    public void Quit()
    {
        quitting = true; retry.Set();
        Process p; lock (gate) p = proc;
        Ask("quit");
        if (p == null) return;
        try { if (!p.WaitForExit(7000)) Kill(p); } catch (InvalidOperationException) { }
    }

    static void Kill(Process p) { try { p.Kill(); } catch (InvalidOperationException) { } catch (System.ComponentModel.Win32Exception) { } }

    // ---- 记录
    public string Logs { get { return Path.Combine(data, "logs"); } }

    void Log(string s)
    {
        try { Directory.CreateDirectory(Logs); File.AppendAllText(Path.Combine(Logs, "window.log"), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + s + "\r\n", Encoding.UTF8); } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }

    string Tail()
    {
        try
        {
            using (var f = new FileStream(Path.Combine(Logs, "hub.log"), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                f.Seek(-Math.Min(f.Length, 1500), SeekOrigin.End);
                string s = new StreamReader(f, Encoding.UTF8).ReadToEnd();
                int k = s.IndexOf('\n'); return k >= 0 && k < s.Length - 1 ? s.Substring(k + 1) : s;
            }
        }
        catch (IOException) { return ""; } catch (UnauthorizedAccessException) { return ""; }
    }
}
