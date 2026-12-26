using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Xingyu
{
    internal static class Program
    {
        internal const string Title = "星语 v3";

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool firstInstance;
            const string instanceName = @"Local\Xingyu.V3.Tray.19305.19330";
            using (var showWindow = new EventWaitHandle(false, EventResetMode.AutoReset, instanceName + ".ShowWindow"))
            using (var instance = new Mutex(true, instanceName, out firstInstance))
            {
                if (!firstInstance)
                {
                    showWindow.Set();
                    return;
                }

                try
                {
                    using (var tray = new ChatTray(showWindow))
                        Application.Run(tray);
                }
                catch (Exception error)
                {
                    MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                finally
                {
                    instance.ReleaseMutex();
                }
            }
        }
    }

    internal sealed class ChatTray : ApplicationContext
    {
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunName = "XingyuV3GroupChat";
        private const int DaemonPort = 19305;
        private const int GatewayPort = 19330;

        private readonly ServiceHost services;
        private readonly Icon icon;
        private readonly NotifyIcon tray;
        private readonly ContextMenuStrip menu;
        private readonly ToolStripMenuItem restartItem;
        private readonly ToolStripMenuItem autoStartItem;
        private readonly ToolStripMenuItem copyRemoteItem;
        private readonly EventWaitHandle showWindow;
        private readonly System.Windows.Forms.Timer refreshTimer;
        private readonly CancellationTokenSource shutdown = new CancellationTokenSource();
        private RegisteredWaitHandle showWindowWait;
        private ConnectionWindow window;
        private string remoteLink;
        private string cachedFirewall;
        private TailscaleStatus cachedTailscale;
        private bool forceFirewallCheck = true;
        private int statusRevision;
        private bool refreshing;
        private bool busy;
        private bool resetting;
        private bool tailscaleBusy;
        private bool firewallBusy;
        private bool exiting;
        private bool disposed;

        internal ChatTray(EventWaitHandle showWindow)
        {
            this.showWindow = showWindow;
            services = new ServiceHost(AppDomain.CurrentDomain.BaseDirectory, DaemonPort, GatewayPort);
            icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? StarIcon.Create();
            menu = new ContextMenuStrip();
            menu.Items.Add("打开星语 v3 桌面端", null, OpenComputerChat);
            menu.Items.Add("手机 / iPad 连接（查看链接）", null, ShowConnection);
            copyRemoteItem = new ToolStripMenuItem("复制异地链接（Tailscale）", null, CopyRemoteLink) { Enabled = false };
            menu.Items.Add(copyRemoteItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("💾 立即热备数据库 (SQLite)", null, TriggerHotBackup);
            menu.Items.Add("🛡️ 以管理员权限重启 (UAC)", null, LaunchElevatedV3);
            restartItem = new ToolStripMenuItem("重启后台服务", null, RestartServices);
            autoStartItem = new ToolStripMenuItem("开机自启", null, ToggleAutoStart);
            menu.Items.Add(restartItem);
            menu.Items.Add(autoStartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出星语 v3", null, ExitTray);
            menu.Opening += delegate { ReadAutoStart(); RefreshStatus(true); };

            tray = new NotifyIcon { Icon = icon, Text = Program.Title, ContextMenuStrip = menu, Visible = true };
            tray.MouseDoubleClick += delegate(object sender, MouseEventArgs args)
            {
                if (args.Button == MouseButtons.Left)
                    ShowConnection(sender, args);
            };
            tray.BalloonTipClicked += ShowConnection;

            refreshTimer = new System.Windows.Forms.Timer { Interval = 15000 };
            refreshTimer.Tick += delegate { RefreshStatus(false); };
            Application.Idle += StartOnIdle;
        }

        private void StartOnIdle(object sender, EventArgs args)
        {
            Application.Idle -= StartOnIdle;
            SynchronizationContext dispatcher = SynchronizationContext.Current;
            showWindowWait = ThreadPool.RegisterWaitForSingleObject(showWindow, delegate
            {
                try { dispatcher.Post(delegate { ShowConnection(this, EventArgs.Empty); }, null); }
                catch (InvalidOperationException) { }
            }, null, Timeout.Infinite, false);
            refreshTimer.Start();
            tray.ShowBalloonTip(5000, Program.Title,
                "星语三人群聊已在后台启动，右键托盘图标可复制手机链接", ToolTipIcon.Info);
            StartServices(false);
        }

        private void RestartServices(object sender, EventArgs args)
        {
            StartServices(true);
        }

        private async void TriggerHotBackup(object sender, EventArgs args)
        {
            if (exiting) return;
            try
            {
                string token = MobileLinks.ReadToken();
                if (token.Length == 0)
                {
                    tray.ShowBalloonTip(2500, Program.Title, "尚未读取到 v3 网关令牌，请先启动服务。", ToolTipIcon.Warning);
                    return;
                }
                string msg = await Task.Run(delegate
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:19330/v1/storage/backup");
                    req.Method = "POST";
                    req.Timeout = 8000;
                    req.Headers["Authorization"] = "Bearer " + token;
                    req.ContentType = "application/json";
                    byte[] payload = Encoding.UTF8.GetBytes("{}");
                    req.ContentLength = payload.Length;
                    using (var s = req.GetRequestStream()) s.Write(payload, 0, payload.Length);
                    using (var res = (HttpWebResponse)req.GetResponse())
                    using (var r = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                        return r.ReadToEnd();
                });
                tray.ShowBalloonTip(3000, Program.Title,
                    msg.IndexOf("\"ok\":true", StringComparison.OrdinalIgnoreCase) >= 0 ? "SQLite 数据库热备成功！" : "热备完成。",
                    ToolTipIcon.Info);
            }
            catch (Exception error)
            {
                tray.ShowBalloonTip(3500, Program.Title, "热备失败：" + error.Message, ToolTipIcon.Warning);
            }
        }

        private void LaunchElevatedV3(object sender, EventArgs args)
        {
            if (exiting) return;
            try
            {
                string baseDir = AppDomain.CurrentDomain.BaseDirectory;
                string ps1 = Path.Combine(baseDir, "Start-Xingyu-v3-Admin.ps1");
                if (!File.Exists(ps1))
                {
                    ShowMessage("未找到 Start-Xingyu-v3-Admin.ps1，请确认放在 v3 根目录运行。", MessageBoxIcon.Warning);
                    return;
                }
                Process.Start(new ProcessStartInfo("powershell.exe",
                    "-NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"" + ps1 + "\" -Silent")
                {
                    UseShellExecute = true,
                    Verb = "runas"
                });
            }
            catch (Win32Exception)
            {
            }
            catch (Exception error)
            {
                ShowMessage("管理员重启失败：" + error.Message, MessageBoxIcon.Warning);
            }
        }

        private async void StartServices(bool restart)
        {
            if (busy || exiting)
                return;

            busy = true;
            restartItem.Enabled = false;
            if (window != null)
                window.SetBusy(true);

            CancellationToken cancel = shutdown.Token;
            try
            {
                await Task.Run(delegate
                {
                    services.StartAvailable(restart, cancel);
                    if (services.GatewayShouldHaveToken)
                        MobileLinks.WaitForToken(cancel);
                });
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception error)
            {
                services.Log.Add("托盘", error.Message);
            }
            finally
            {
                busy = false;
                if (!exiting)
                {
                    restartItem.Enabled = true;
                    if (window != null)
                        window.SetBusy(false);
                    RefreshStatus();
                }
            }
        }

        private void ShowConnection(object sender, EventArgs args)
        {
            if (exiting)
                return;

            if (window == null || window.IsDisposed)
            {
                window = new ConnectionWindow(icon, OpenComputerChat, CopyRemoteLink, SetUpTailscale, AllowFirewall, ResetToken);
                window.SetBusy(busy);
                window.SetTailscaleBusy(tailscaleBusy);
                window.SetFirewallBusy(firewallBusy);
            }
            window.Show();
            if (window.WindowState == FormWindowState.Minimized)
                window.WindowState = FormWindowState.Normal;
            window.Activate();
            forceFirewallCheck = true;
            refreshTimer.Interval = 5000;
            RefreshStatus(true);
        }

        private void RefreshStatus()
        {
            RefreshStatus(false);
        }

        private async void RefreshStatus(bool forceFull)
        {
            if (refreshing || exiting)
                return;

            refreshing = true;
            bool showDetails = window != null && window.Visible;
            refreshTimer.Interval = showDetails ? 5000 : 30000;
            bool readLinks = !resetting;
            bool checkFirewall = showDetails && (forceFirewallCheck || cachedFirewall == null);
            TailscaleStatus previousTailscale = cachedTailscale;
            string previousFirewall = cachedFirewall;
            int revision = statusRevision;
            try
            {
                ConnectionState state = await Task.Run(delegate
                {
                    NetworkAddresses addresses = NetworkAddresses.Read();
                    TailscaleStatus tailscale = (showDetails || forceFull || previousTailscale == null ||
                        !string.Equals(previousTailscale.IPv4, addresses.TailscaleIPv4, StringComparison.Ordinal))
                        ? TailscaleStatus.Query(addresses.TailscaleIPv4)
                        : previousTailscale;
                    string token = readLinks ? MobileLinks.ReadToken() : string.Empty;
                    string firewall = checkFirewall ? GatewayFirewall.ReadStatus() : previousFirewall;
                    return new ConnectionState(services.GetStates(), tailscale,
                        tailscale.Online && token.Length != 0 ? MobileLinks.Build(tailscale.IPv4, token) : null,
                        showDetails ? MobileLinks.BuildLanLinks(addresses.LanIPv4, token) : null,
                        showDetails ? firewall : null);
                });

                if (exiting || revision != statusRevision)
                    return;

                cachedTailscale = state.Tailscale;
                if (checkFirewall && state.Firewall != null)
                {
                    cachedFirewall = state.Firewall;
                    forceFirewallCheck = false;
                }
                remoteLink = state.RemoteLink;
                copyRemoteItem.Enabled = remoteLink != null;
                tray.Text = string.Format("{0} | 19305 {1} · 19330 {2}", Program.Title,
                    state.Statuses[0].ShortText, state.Statuses[1].ShortText);
                if (window != null && window.Visible)
                    window.UpdateState(state, services.Log.Read());
            }
            catch (Exception error)
            {
                services.Log.Add("状态", error.Message);
            }
            finally
            {
                refreshing = false;
                if (!exiting && revision != statusRevision)
                    RefreshStatus(true);
            }

            if (!exiting && !showDetails && window != null && window.Visible)
                RefreshStatus(true);
        }

        private async void OpenComputerChat(object sender, EventArgs args)
        {
            if (exiting || resetting)
                return;

            CancellationToken cancel = shutdown.Token;
            int revision = statusRevision;
            try
            {
                string token = await Task.Run(delegate { return MobileLinks.WaitForToken(cancel); });
                if (exiting || revision != statusRevision)
                    return;

                if (token.Length == 0)
                {
                    ShowConnection(sender, args);
                    ShowMessage("还没读到星语 v3 网关的连接令牌，请查看 19330 的状态和运行日志。", MessageBoxIcon.Information);
                    return;
                }

                string url = MobileLinks.BuildDesktop("127.0.0.1", token);
                try
                {
                    OpenShell(url, string.Empty);
                }
                catch (Win32Exception)
                {
                    OpenShell("microsoft-edge:" + url, string.Empty);
                }
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception error)
            {
                ShowMessage("打开电脑群聊失败。\r\n" + error.Message, MessageBoxIcon.Warning);
            }
        }

        private void CopyRemoteLink(object sender, EventArgs args)
        {
            if (resetting || remoteLink == null)
                return;
            try
            {
                Clipboard.SetText(remoteLink);
                if (window != null && window.Visible)
                    window.ShowActivity("已复制异地链接");
                else
                    tray.ShowBalloonTip(1800, Program.Title, "已复制异地链接。", ToolTipIcon.Info);
            }
            catch (ExternalException)
            {
                ShowMessage("剪贴板暂不可用，请稍后再试。", MessageBoxIcon.Warning);
            }
        }

        private async void SetUpTailscale(object sender, EventArgs args)
        {
            if (tailscaleBusy || exiting)
                return;
            tailscaleBusy = true;
            window.SetTailscaleBusy(true);
            CancellationToken cancel = shutdown.Token;
            try
            {
                string message = await Task.Run(delegate { return TailscaleStatus.SetUp(cancel); });
                if (!exiting && message != null)
                    window.ShowActivity(message);
            }
            catch (OperationCanceledException) { }
            catch (Exception error)
            {
                if (!exiting)
                    ShowMessage("打开 Tailscale 失败。\r\n" + error.Message, MessageBoxIcon.Warning);
            }
            finally
            {
                tailscaleBusy = false;
                if (!exiting)
                {
                    window.SetTailscaleBusy(false);
                    RefreshStatus();
                }
            }
        }

        private async void AllowFirewall(object sender, EventArgs args)
        {
            if (firewallBusy || exiting)
                return;
            firewallBusy = true;
            window.SetFirewallBusy(true);
            CancellationToken cancel = shutdown.Token;
            try
            {
                string status = await Task.Run(delegate { return GatewayFirewall.Allow(cancel); });
                if (!exiting)
                    window.ShowActivity(status);
            }
            catch (OperationCanceledException) { }
            catch (Win32Exception error)
            {
                if (!exiting && error.NativeErrorCode == 1223)
                    window.ShowActivity("已取消防火墙授权");
                else if (!exiting)
                    ShowMessage("放行防火墙失败。\r\n" + error.Message, MessageBoxIcon.Warning);
            }
            catch (Exception error)
            {
                if (!exiting)
                    ShowMessage("放行防火墙失败。\r\n" + error.Message, MessageBoxIcon.Warning);
            }
            finally
            {
                firewallBusy = false;
                if (!exiting)
                {
                    window.SetFirewallBusy(false);
                    forceFirewallCheck = true;
                    RefreshStatus(true);
                }
            }
        }

        private async void ResetToken(object sender, EventArgs args)
        {
            if (busy || exiting || MessageBox.Show(window,
                "重置会断开手机连接，并让所有旧链接失效。确定要生成新密钥吗？",
                Program.Title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                return;

            busy = resetting = true;
            statusRevision++;
            remoteLink = null;
            copyRemoteItem.Enabled = false;
            restartItem.Enabled = false;
            window.ClearLinks();
            window.SetBusy(true);
            CancellationToken cancel = shutdown.Token;
            try
            {
                await Task.Run(delegate { services.ResetGatewayToken(cancel); });
                if (!exiting)
                    window.ShowActivity("密钥已重置，请复制新链接");
            }
            catch (OperationCanceledException) { }
            catch (Exception error)
            {
                if (!exiting)
                    ShowMessage(error.Message, MessageBoxIcon.Warning);
            }
            finally
            {
                busy = resetting = false;
                statusRevision++;
                if (!exiting)
                {
                    restartItem.Enabled = true;
                    window.SetBusy(false);
                    RefreshStatus();
                }
            }
        }

        internal static void OpenShell(string file, string arguments)
        {
            using (Process process = Process.Start(new ProcessStartInfo(file, arguments) { UseShellExecute = true }))
            {
                // A shell handler can open the request in an existing process.
            }
        }

        private static string RunCommand
        {
            get { return Paths.Quote(Application.ExecutablePath); }
        }

        private void ReadAutoStart()
        {
            autoStartItem.Enabled = true;
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKey))
                {
                    string value = key == null ? null : key.GetValue(RunName) as string;
                    autoStartItem.Checked = string.Equals(value, RunCommand, StringComparison.OrdinalIgnoreCase);
                }
            }
            catch (Exception error)
            {
                autoStartItem.Enabled = false;
                services.Log.Add("开机自启", error.Message);
            }
        }

        private void ToggleAutoStart(object sender, EventArgs args)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    if (autoStartItem.Checked)
                        key.DeleteValue(RunName, false);
                    else
                        key.SetValue(RunName, RunCommand, RegistryValueKind.String);
                }
            }
            catch (Exception error)
            {
                ShowMessage("无法修改开机自启设置。\r\n" + error.Message, MessageBoxIcon.Warning);
            }
            ReadAutoStart();
        }

        private void ShowMessage(string text, MessageBoxIcon image)
        {
            if (window != null && window.Visible)
                MessageBox.Show(window, text, Program.Title, MessageBoxButtons.OK, image);
            else
                MessageBox.Show(text, Program.Title, MessageBoxButtons.OK, image);
        }

        private async void ExitTray(object sender, EventArgs args)
        {
            if (exiting)
                return;

            exiting = true;
            shutdown.Cancel();
            refreshTimer.Stop();
            tray.Visible = false;
            if (window != null)
                window.Hide();

            try
            {
                await Task.Run(delegate { services.Dispose(); });
            }
            finally
            {
                ExitThread();
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !disposed)
            {
                disposed = true;
                exiting = true;
                Application.Idle -= StartOnIdle;
                if (showWindowWait != null)
                    showWindowWait.Unregister(null);
                shutdown.Cancel();
                refreshTimer.Dispose();
                tray.Dispose();
                menu.Dispose();
                if (window != null)
                    window.Dispose();
                icon.Dispose();
                services.Dispose();
                shutdown.Dispose();
            }
            base.Dispose(disposing);
        }
    }

    internal sealed class ConnectionState
    {
        internal readonly ServiceStatus[] Statuses;
        internal readonly TailscaleStatus Tailscale;
        internal readonly string RemoteLink;
        internal readonly string[] LanLinks;
        internal readonly string Firewall;

        internal ConnectionState(ServiceStatus[] statuses, TailscaleStatus tailscale, string remoteLink,
            string[] lanLinks, string firewall)
        {
            Statuses = statuses;
            Tailscale = tailscale;
            RemoteLink = remoteLink;
            LanLinks = lanLinks;
            Firewall = firewall;
        }
    }

    internal static class MobileLinks
    {
        private static readonly string TokenPath = Path.Combine(
            Environment.GetEnvironmentVariable("USERPROFILE") ?? Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            ".xingyu-v3-token");

        internal static string WaitForToken(CancellationToken cancel)
        {
            var elapsed = Stopwatch.StartNew();
            for (;;)
            {
                cancel.ThrowIfCancellationRequested();
                string token = ReadToken();
                int remaining = 3000 - (int)elapsed.ElapsedMilliseconds;
                if (token.Length != 0 || remaining <= 0)
                    return token;
                Thread.Sleep(Math.Min(120, remaining));
            }
        }

        internal static string[] BuildLanLinks(IEnumerable<string> addresses, string token)
        {
            return token.Length == 0 ? new string[0] : addresses.Select(address => Build(address, token)).ToArray();
        }

        internal static string NewToken()
        {
            var bytes = new byte[32];
            using (var random = new RNGCryptoServiceProvider())
                random.GetBytes(bytes);
            return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }

        internal static void ReplaceToken()
        {
            string temporary = TokenPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var file = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (var writer = new StreamWriter(file, new UTF8Encoding(false)))
                    writer.Write(NewToken());
                if (File.Exists(TokenPath))
                    File.Replace(temporary, TokenPath, null);
                else
                    File.Move(temporary, TokenPath);
            }
            finally
            {
                File.Delete(temporary);
            }
        }

        internal static string Build(string address, string token)
        {
            return string.Format("http://{0}:19330/#token={1}", address, Uri.EscapeDataString(token));
        }

        internal static string BuildDesktop(string address, string token)
        {
            return string.Format("http://{0}:19330/desktop/#token={1}", address, Uri.EscapeDataString(token));
        }

        internal static string ReadToken()
        {
            try { return File.ReadAllText(TokenPath).Trim(); }
            catch (IOException) { return string.Empty; }
            catch (UnauthorizedAccessException) { return string.Empty; }
        }
    }

    internal sealed class NetworkAddresses
    {
        internal readonly string[] LanIPv4;
        internal readonly string TailscaleIPv4;

        private NetworkAddresses(string[] lanIPv4, string tailscaleIPv4)
        {
            LanIPv4 = lanIPv4;
            TailscaleIPv4 = tailscaleIPv4;
        }

        internal static bool IsTailscaleIPv4(IPAddress address)
        {
            if (address.AddressFamily != AddressFamily.InterNetwork)
                return false;
            byte[] bytes = address.GetAddressBytes();
            return bytes[0] == 100 && bytes[1] >= 64 && bytes[1] <= 127;
        }

        internal static NetworkAddresses Read()
        {
            var addresses = new List<string>();
            var secondary = new List<string>();
            string tailscale = null;
            foreach (NetworkInterface network in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (network.OperationalStatus != OperationalStatus.Up)
                    continue;

                try
                {
                    IPInterfaceProperties properties = network.GetIPProperties();
                    bool hasGateway = properties.GatewayAddresses.Any(gateway =>
                        gateway.Address.AddressFamily == AddressFamily.InterNetwork && !gateway.Address.Equals(IPAddress.Any));
                    bool tailscaleAdapter = IsTailscaleAdapter(network);
                    List<string> target = hasGateway ? addresses : secondary;
                    foreach (UnicastIPAddressInformation ip in properties.UnicastAddresses)
                    {
                        IPAddress address = ip.Address;
                        if (address.AddressFamily != AddressFamily.InterNetwork ||
                            IPAddress.IsLoopback(address) || address.Equals(IPAddress.Any))
                            continue;
                        if (IsTailscaleIPv4(address))
                        {
                            if (tailscaleAdapter && tailscale == null)
                                tailscale = address.ToString();
                        }
                        else if (!tailscaleAdapter)
                            target.Add(address.ToString());
                    }
                }
                catch (NetworkInformationException)
                {
                    // The adapter can disappear while Windows is enumerating it.
                }
            }
            return new NetworkAddresses(addresses.Concat(secondary).Distinct().ToArray(), tailscale);
        }

        internal static bool AllowsGatewayClient(IPAddress local, IPAddress remote)
        {
            if (IPAddress.IsLoopback(local))
                return IPAddress.IsLoopback(remote);
            if (IPAddress.IsLoopback(remote))
                return false;

            foreach (NetworkInterface network in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (network.OperationalStatus != OperationalStatus.Up)
                    continue;
                try
                {
                    foreach (UnicastIPAddressInformation ip in network.GetIPProperties().UnicastAddresses)
                    {
                        if (!ip.Address.Equals(local))
                            continue;
                        if (IsTailscaleAdapter(network))
                            return IsTailscaleIPv4(local) && IsTailscaleIPv4(remote);
                        if (!IsTailscaleIPv4(local) && !IsTailscaleIPv4(remote) && InSameSubnet(local, remote, ip.IPv4Mask))
                            return true;
                    }
                }
                catch (NetworkInformationException) { }
            }
            return false;
        }

        private static bool IsTailscaleAdapter(NetworkInterface network)
        {
            return network.Name.IndexOf("Tailscale", StringComparison.OrdinalIgnoreCase) >= 0 ||
                network.Description.IndexOf("Tailscale", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        internal static bool InSameSubnet(IPAddress local, IPAddress remote, IPAddress mask)
        {
            if (mask == null || mask.Equals(IPAddress.Any) || local.AddressFamily != AddressFamily.InterNetwork ||
                remote.AddressFamily != AddressFamily.InterNetwork)
                return false;
            byte[] localBytes = local.GetAddressBytes();
            byte[] remoteBytes = remote.GetAddressBytes();
            byte[] maskBytes = mask.GetAddressBytes();
            for (int i = 0; i < localBytes.Length; i++)
                if ((localBytes[i] & maskBytes[i]) != (remoteBytes[i] & maskBytes[i]))
                    return false;
            return true;
        }
    }

    internal sealed class TailscaleStatus
    {
        private const string DownloadUrl = "https://tailscale.com/download/windows";
        private static readonly Regex LoginUrl = new Regex(@"https://login\.tailscale\.com/[^\s]+",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        internal readonly bool Installed;
        internal readonly string BackendState;
        internal readonly string IPv4;
        internal readonly string DnsName;

        private TailscaleStatus(bool installed, string backendState, string ipv4, string dnsName)
        {
            Installed = installed;
            BackendState = backendState;
            IPv4 = ipv4;
            DnsName = dnsName;
        }

        internal bool Online
        {
            get { return IPv4 != null; }
        }

        internal static TailscaleStatus Query(string adapterIPv4)
        {
            string cli = FindExecutable("tailscale.exe");
            return Query(cli, cli != null || FindExecutable("tailscale-ipn.exe") != null, adapterIPv4);
        }

        private static TailscaleStatus Query(string cli, bool installed, string adapterIPv4)
        {
            CommandResult result = cli == null ? null : Commands.Capture(cli, "status --json", 1500, Encoding.UTF8);
            return FromJson(installed, result == null ? null : result.Output, adapterIPv4);
        }

        internal static TailscaleStatus FromJson(bool installed, string json, string adapterIPv4)
        {
            string backendState = null;
            string ipv4 = null;
            string dnsName = null;
            if (!string.IsNullOrWhiteSpace(json))
            {
                try
                {
                    var serializer = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
                    var status = serializer.DeserializeObject(json) as IDictionary<string, object>;
                    backendState = Field(status, "BackendState") as string;
                    var self = Field(status, "Self") as IDictionary<string, object>;
                    var ips = Field(self, "TailscaleIPs") as object[];
                    if (ips != null)
                    {
                        foreach (object value in ips)
                        {
                            IPAddress address;
                            if (IPAddress.TryParse(value as string, out address) && NetworkAddresses.IsTailscaleIPv4(address))
                            {
                                ipv4 = address.ToString();
                                break;
                            }
                        }
                    }
                    dnsName = (Field(self, "DNSName") as string ?? string.Empty).TrimEnd('.');
                    if (Uri.CheckHostName(dnsName) != UriHostNameType.Dns)
                        dnsName = null;
                }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
            }

            if (backendState == "Running")
                ipv4 = ipv4 ?? adapterIPv4;
            else
                ipv4 = string.IsNullOrEmpty(backendState) ? adapterIPv4 : null;
            return new TailscaleStatus(installed || adapterIPv4 != null, backendState, ipv4, dnsName);
        }

        private static object Field(IDictionary<string, object> record, string key)
        {
            object value;
            return record != null && record.TryGetValue(key, out value) ? value : null;
        }

        private static string FindExecutable(string file)
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var directories = new[]
            {
                Path.Combine(Environment.GetEnvironmentVariable("ProgramW6432") ?? @"C:\Program Files", "Tailscale"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Tailscale"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Tailscale"),
                Path.Combine(local, @"Programs\Tailscale"),
                Path.Combine(local, "Tailscale")
            };
            string found = directories.Select(directory => Paths.FindInDirectory(directory, file))
                .FirstOrDefault(candidate => candidate != null);
            if (found != null)
                return found;

            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            {
                foreach (RegistryHive hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
                {
                    try
                    {
                        using (RegistryKey root = RegistryKey.OpenBaseKey(hive, view))
                        using (RegistryKey app = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + file))
                        using (RegistryKey tailscale = root.OpenSubKey(@"SOFTWARE\Tailscale IPN"))
                        {
                            string path = app == null ? null : app.GetValue(null) as string;
                            if (path != null)
                            {
                                path = path.Trim().Trim('"');
                                if (Paths.IsAbsolute(path) && File.Exists(path))
                                    return path;
                            }
                            found = Paths.FindInDirectory(tailscale == null ? null : tailscale.GetValue("InstallDir") as string, file);
                            if (found != null)
                                return found;
                        }
                    }
                    catch (IOException) { }
                    catch (SecurityException) { }
                    catch (UnauthorizedAccessException) { }
                }
            }
            return Paths.FindOnPath(file);
        }

        internal static string SetUp(CancellationToken cancel)
        {
            string cli = FindExecutable("tailscale.exe");
            string panel = FindExecutable("tailscale-ipn.exe");
            if (cli == null && panel == null)
            {
                string aliases = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    @"Microsoft\WindowsApps");
                string winget = Paths.FindInDirectory(aliases, "winget.exe") ?? Paths.FindOnPath("winget.exe");
                if (winget == null || !Install(winget, cancel))
                {
                    ChatTray.OpenShell(DownloadUrl, string.Empty);
                    return "已打开 Tailscale 官方下载页";
                }
                cli = FindExecutable("tailscale.exe");
                panel = FindExecutable("tailscale-ipn.exe");
                if (cli == null && panel == null)
                    return "安装已结束，正在等待 Tailscale 出现。";
            }

            TailscaleStatus status = Query(cli, true, NetworkAddresses.Read().TailscaleIPv4);
            cancel.ThrowIfCancellationRequested();
            if (status.BackendState != "Running" && !status.Online && cli != null && OpenLogin(cli, cancel))
                return "请在浏览器完成登录（已连接时会自动刷新）";

            if (panel != null)
            {
                ChatTray.OpenShell(panel, string.Empty);
                return status.Online ? "Tailscale 已就绪，可在托盘查看面板" : "请在 Tailscale 托盘菜单中登录";
            }

            return status.Online ? "Tailscale 已就绪" : "请检查 Windows 中的 Tailscale 服务后重试";
        }

        private static bool Install(string winget, CancellationToken cancel)
        {
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                "/d /s /c \"\"%XINGYU_WINGET_EXE%\" install --id Tailscale.Tailscale --exact --accept-source-agreements --accept-package-agreements\"")
            {
                UseShellExecute = false,
                WorkingDirectory = Environment.SystemDirectory
            };
            start.EnvironmentVariables["XINGYU_WINGET_EXE"] = winget;
            try
            {
                using (Process process = Process.Start(start))
                    return process != null && Commands.WaitForExit(process, cancel) == 0;
            }
            catch (Win32Exception) { return false; }
        }

        private static bool OpenLogin(string cli, CancellationToken cancel)
        {
            using (var process = new Process { StartInfo = Commands.Hidden(cli, "up", Encoding.UTF8) })
            {
                string login = null;
                DataReceivedEventHandler readLogin = delegate(object sender, DataReceivedEventArgs args)
                {
                    if (args.Data == null)
                        return;
                    Match match = LoginUrl.Match(args.Data);
                    Uri uri;
                    if (match.Success && Uri.TryCreate(match.Value, UriKind.Absolute, out uri) &&
                        uri.Scheme == Uri.UriSchemeHttps && uri.Host == "login.tailscale.com" && uri.IsDefaultPort)
                        Interlocked.CompareExchange(ref login, uri.AbsoluteUri, null);
                };
                process.OutputDataReceived += readLogin;
                process.ErrorDataReceived += readLogin;
                try
                {
                    if (!process.Start())
                        return false;
                }
                catch (Win32Exception) { return false; }
                try
                {
                    process.BeginOutputReadLine();
                    process.BeginErrorReadLine();
                    var elapsed = Stopwatch.StartNew();
                    while (elapsed.ElapsedMilliseconds < 10000)
                    {
                        cancel.ThrowIfCancellationRequested();
                        string url = Volatile.Read(ref login);
                        if (url != null)
                        {
                            ChatTray.OpenShell(url, string.Empty);
                            return true;
                        }
                        if (process.WaitForExit(100))
                        {
                            // Let the redirected streams deliver any last line before trying the panel.
                            Thread.Sleep(100);
                            if (Volatile.Read(ref login) == null)
                                return false;
                        }
                    }
                    return false;
                }
                finally { Commands.TryStop(process); }
            }
        }
    }

    internal static class GatewayFirewall
    {
        private const string RuleName = "XingyuV3-19330";
        private const string RuleScope = "localsubnet,100.64.0.0/10";
        private const string RuleMatch = "name=" + RuleName;
        private const string RuleAdd = "advfirewall firewall add rule " + RuleMatch +
            " dir=in action=allow protocol=TCP localport=19330 profile=any remoteip=" + RuleScope;

        private static string Netsh { get { return Path.Combine(Environment.SystemDirectory, "netsh.exe"); } }

        internal static string ReadStatus()
        {
            object policyObj = null;
            object rulesObj = null;
            object ruleObj = null;
            try
            {
                policyObj = Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2", true));
                dynamic policy = policyObj;
                rulesObj = policy.Rules;
                dynamic rules = rulesObj;
                try
                {
                    ruleObj = rules.Item(RuleName);
                }
                catch (FileNotFoundException)
                {
                    return "未放行";
                }
                catch (COMException error)
                {
                    if (error.ErrorCode == unchecked((int)0x80070002))
                        return "未放行";
                    return "防火墙状态待确认";
                }

                dynamic rule = ruleObj;
                if (!IsExactRule(rule))
                    return "未放行（规则需更新）";
                return "已放行";
            }
            catch (COMException) { return "防火墙状态待确认"; }
            finally
            {
                if (ruleObj != null) Marshal.ReleaseComObject(ruleObj);
                if (rulesObj != null) Marshal.ReleaseComObject(rulesObj);
                if (policyObj != null) Marshal.ReleaseComObject(policyObj);
            }
        }

        private static bool IsExactRule(dynamic rule)
        {
            return (bool)rule.Enabled && (int)rule.Direction == 1 && (int)rule.Action == 1 &&
                (int)rule.Protocol == 6 && (string)rule.LocalPorts == "19330" && ((int)rule.Profiles & 7) == 7 &&
                (string)rule.LocalAddresses == "*" && (string)rule.RemotePorts == "*" &&
                string.IsNullOrEmpty((string)rule.ApplicationName) && string.IsNullOrEmpty((string)rule.ServiceName) &&
                string.Equals((string)rule.InterfaceTypes, "All", StringComparison.OrdinalIgnoreCase) &&
                rule.Interfaces == null && !(bool)rule.EdgeTraversal && IsExactScope((string)rule.RemoteAddresses);
        }

        internal static bool IsExactScope(string addresses)
        {
            string[] parts = (addresses ?? string.Empty).Split(',');
            return parts.Length == 2 &&
                parts.Any(value => string.Equals(value.Trim(), "LocalSubnet", StringComparison.OrdinalIgnoreCase)) &&
                parts.Any(value => value.Trim() == "100.64.0.0/10" || value.Trim() == "100.64.0.0/255.192.0.0");
        }

        internal static string Allow(CancellationToken cancel)
        {
            string netsh = Paths.Quote(Netsh);
            string command = netsh + " advfirewall firewall delete rule " + RuleMatch + " & " + netsh + " " + RuleAdd;
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), "/d /s /c \"" + command + "\"")
            {
                UseShellExecute = true,
                Verb = "runas",
                WorkingDirectory = Environment.SystemDirectory,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            cancel.ThrowIfCancellationRequested();
            using (Process process = Process.Start(start))
            {
                if (process == null || Commands.WaitForExit(process, cancel) != 0)
                    throw new InvalidOperationException("Windows 未能添加 19330 入站规则。");
            }
            return "防火墙" + ReadStatus();
        }
    }

    internal sealed class CommandResult
    {
        internal readonly int ExitCode;
        internal readonly string Output;

        internal CommandResult(int exitCode, string output)
        {
            ExitCode = exitCode;
            Output = output;
        }
    }

    internal static class Commands
    {
        internal static ProcessStartInfo Hidden(string file, string arguments, Encoding encoding)
        {
            return new ProcessStartInfo(file, arguments)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = encoding,
                StandardErrorEncoding = encoding,
                WorkingDirectory = Environment.SystemDirectory
            };
        }

        internal static CommandResult Capture(string file, string arguments, int timeout, Encoding encoding)
        {
            using (var process = new Process { StartInfo = Hidden(file, arguments, encoding) })
            {
                var elapsed = Stopwatch.StartNew();
                try
                {
                    if (!process.Start())
                        return null;
                    Task<string> output = process.StandardOutput.ReadToEndAsync();
                    Task<string> error = process.StandardError.ReadToEndAsync();
                    if (!process.WaitForExit(Math.Max(0, timeout - (int)elapsed.ElapsedMilliseconds)) ||
                        !Task.WaitAll(new Task[] { output, error }, Math.Max(0, timeout - (int)elapsed.ElapsedMilliseconds)))
                        return null;
                    return new CommandResult(process.ExitCode, output.Result);
                }
                catch (Win32Exception) { return null; }
                catch (InvalidOperationException) { return null; }
                catch (AggregateException) { return null; }
                finally { TryStop(process); }
            }
        }

        internal static int WaitForExit(Process process, CancellationToken cancel)
        {
            while (!process.WaitForExit(200))
                cancel.ThrowIfCancellationRequested();
            return process.ExitCode;
        }

        internal static void TryStop(Process process)
        {
            try
            {
                if (!process.HasExited)
                    process.Kill();
            }
            catch (InvalidOperationException) { }
            catch (Win32Exception) { }
        }
    }

    internal sealed class GatewayRelay : IDisposable
    {
        private const string ReadyPrefix = "http://127.0.0.1:";
        private const int MaxConnections = 128;
        private readonly object lifecycle = new object();
        private readonly HashSet<TcpClient> clients = new HashSet<TcpClient>();
        private readonly TcpListener listener;
        private readonly int publicPort;
        private int targetPort;
        private bool disposed;

        internal GatewayRelay(IPEndPoint address)
        {
            listener = new TcpListener(address) { ExclusiveAddressUse = true };
            try { listener.Start(MaxConnections); }
            catch
            {
                listener.Stop();
                throw;
            }
            publicPort = ((IPEndPoint)listener.LocalEndpoint).Port;
            AcceptClients();
        }

        internal void ReadGatewayOutput(string line)
        {
            if (line == null || !line.StartsWith(ReadyPrefix, StringComparison.Ordinal))
                return;
            int end = line.IndexOf("/#token=", ReadyPrefix.Length, StringComparison.Ordinal);
            int port;
            if (end > ReadyPrefix.Length && int.TryParse(line.Substring(ReadyPrefix.Length, end - ReadyPrefix.Length),
                NumberStyles.None, CultureInfo.InvariantCulture, out port) && port > 0 && port <= ushort.MaxValue &&
                port != publicPort)
                Interlocked.CompareExchange(ref targetPort, port, 0);
        }

        private async void AcceptClients()
        {
            for (;;)
            {
                TcpClient client;
                try { client = await listener.AcceptTcpClientAsync().ConfigureAwait(false); }
                catch (ObjectDisposedException) { return; }
                catch (InvalidOperationException) { return; }
                catch (SocketException) { return; }

                lock (lifecycle)
                {
                    if (disposed || clients.Count >= MaxConnections)
                    {
                        client.Close();
                        continue;
                    }
                    clients.Add(client);
                }
                Forward(client);
            }
        }

        private async void Forward(TcpClient client)
        {
            try
            {
                int port = Volatile.Read(ref targetPort);
                Socket socket = client.Client;
                if (port == 0 || socket == null)
                    return;
                var local = socket.LocalEndPoint as IPEndPoint;
                var remote = socket.RemoteEndPoint as IPEndPoint;
                if (local == null || remote == null || !NetworkAddresses.AllowsGatewayClient(local.Address, remote.Address))
                    return;

                using (var gateway = new TcpClient(AddressFamily.InterNetwork))
                {
                    client.NoDelay = true;
                    gateway.NoDelay = true;
                    await gateway.ConnectAsync(IPAddress.Loopback, port).ConfigureAwait(false);
                    await Task.WhenAll(Copy(client, gateway), Copy(gateway, client)).ConfigureAwait(false);
                }
            }
            catch (Exception error)
            {
                if (!IsConnectionError(error))
                    throw;
            }
            finally
            {
                lock (lifecycle)
                    clients.Remove(client);
                client.Close();
            }
        }

        private static async Task Copy(TcpClient from, TcpClient to)
        {
            try
            {
                await from.GetStream().CopyToAsync(to.GetStream(), 8192).ConfigureAwait(false);
                Socket socket = to.Client;
                if (socket != null)
                    socket.Shutdown(SocketShutdown.Send);
            }
            catch (Exception error)
            {
                if (!IsConnectionError(error))
                    throw;
                from.Close();
                to.Close();
            }
        }

        private static bool IsConnectionError(Exception error)
        {
            return error is SocketException || error is IOException || error is InvalidOperationException ||
                error is NetworkInformationException;
        }

        public void Dispose()
        {
            lock (lifecycle)
            {
                if (disposed)
                    return;
                disposed = true;
                listener.Stop();
                foreach (TcpClient client in clients)
                    client.Close();
                clients.Clear();
            }
        }
    }

    internal sealed class ServiceHost : IDisposable
    {
        private readonly object lifecycle = new object();
        private readonly Endpoint[] endpoints;
        private readonly string root;
        private bool disposed;
        private volatile bool gatewayShouldHaveToken;
        internal readonly LogBuffer Log = new LogBuffer();

        internal ServiceHost(string executableDirectory, int daemonPort, int gatewayPort)
        {
            root = Path.Combine(executableDirectory, @"work\openteam");
            string scripts = Path.Combine(root, @"packages\openteamcli");
            endpoints = new[]
            {
                new Endpoint(daemonPort, "/ping", IPAddress.Loopback,
                    Path.Combine(scripts, "openteam-daemon.mjs"), string.Format("--port={0}", daemonPort)),
                new Endpoint(gatewayPort, "/v1/health", IPAddress.Any,
                    Path.Combine(scripts, "openteam-mobile-gateway.mjs"), "--host 127.0.0.1 --port 0")
            };
        }

        internal bool GatewayShouldHaveToken
        {
            get { return gatewayShouldHaveToken; }
        }

        internal void StartAvailable(bool restart, CancellationToken cancel)
        {
            lock (lifecycle)
            {
                if (disposed)
                    return;

                cancel.ThrowIfCancellationRequested();
                gatewayShouldHaveToken = false;
                if (restart)
                {
                    Log.Add("托盘", "正在重启由托盘启动的服务。");
                    StopOwned();
                }

                string node = null;
                foreach (Endpoint endpoint in endpoints)
                {
                    cancel.ThrowIfCancellationRequested();
                    try
                    {
                        if (IsOnline(endpoint))
                        {
                            Log.Add(endpoint.Label, "已接入正在运行的服务。");
                            MarkGatewayAvailable(endpoint);
                            continue;
                        }
                        if (!endpoint.IsOwned)
                            endpoint.Stop();
                        if (endpoint.IsOwned || IsPortOccupied(endpoint))
                        {
                            Log.Add(endpoint.Label, "端口已占用，健康检查暂未通过。");
                            continue;
                        }

                        StartEndpoint(endpoint, ref node, cancel);
                    }
                    catch (Exception error)
                    {
                        if (!IsServiceStartError(error))
                            throw;
                        Log.Add(endpoint.Label, "启动失败。" + error.Message);
                    }
                }
            }
        }

        internal void ResetGatewayToken(CancellationToken cancel)
        {
            lock (lifecycle)
            {
                cancel.ThrowIfCancellationRequested();
                if (disposed)
                    return;

                Endpoint gateway = endpoints[1];
                bool owned = gateway.IsOwned;
                if (!owned)
                    gateway.Stop();
                if (!owned && IsPortOccupied(gateway))
                    throw new InvalidOperationException("19330 正由其他程序占用。请先退出那个网关，再重置密钥。");

                string node = NodeLocator.Find();
                if (!File.Exists(gateway.Script))
                    throw new FileNotFoundException("找不到手机网关脚本。", gateway.Script);

                gateway.Stop();
                gatewayShouldHaveToken = false;
                cancel.ThrowIfCancellationRequested();
                if (IsPortOccupied(gateway))
                    throw new InvalidOperationException("19330 端口还在使用，密钥保持原样，请稍后再试。");

                try
                {
                    MobileLinks.ReplaceToken();
                }
                catch (Exception error)
                {
                    if (owned)
                    {
                        try { StartEndpoint(gateway, ref node, cancel); }
                        catch (Exception recovery)
                        {
                            if (!IsServiceStartError(recovery))
                                throw;
                            Log.Add(gateway.Label, "恢复网关失败。" + recovery.Message);
                        }
                    }
                    throw new InvalidOperationException("写入新密钥失败。\r\n" + error.Message, error);
                }

                try
                {
                    StartEndpoint(gateway, ref node, cancel);
                    var elapsed = Stopwatch.StartNew();
                    while (gateway.IsOwned && elapsed.ElapsedMilliseconds < 6000)
                    {
                        cancel.ThrowIfCancellationRequested();
                        if (IsOnline(gateway) && gateway.IsOwned)
                        {
                            Log.Add(gateway.Label, "配对密钥已重置。");
                            return;
                        }
                        cancel.WaitHandle.WaitOne(120);
                    }
                    throw new InvalidOperationException("网关未通过健康检查。");
                }
                catch (Exception error)
                {
                    if (!IsServiceStartError(error))
                        throw;
                    Log.Add(gateway.Label, error.Message);
                    throw new InvalidOperationException("旧链接已失效。手机网关尚未就绪，可在托盘重启后台服务。");
                }
            }
        }

        private void StartEndpoint(Endpoint endpoint, ref string node, CancellationToken cancel)
        {
            endpoint.Stop();
            if (!File.Exists(endpoint.Script))
                throw new FileNotFoundException("找不到服务脚本 " + endpoint.Script);
            if (node == null)
                node = NodeLocator.Find();
            cancel.ThrowIfCancellationRequested();
            var start = new ProcessStartInfo(node, Paths.Quote(endpoint.Script) + " " + endpoint.Arguments)
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
                WorkingDirectory = root
            };
            Action<string> onOutput = null;
            if (endpoint == endpoints[1])
            {
                start.EnvironmentVariables["OPENTEAM_DAEMON_PORT"] = endpoints[0].Label;
                // The gateway and its non-detached descendants share our kill-on-close job.
                start.EnvironmentVariables["XINGYU_TRAY_TTS"] = "1";
                // The shared Node runtime can have its own firewall rules. Only the tray listens externally.
                endpoint.Relay = new GatewayRelay(endpoint.BindAddress);
                onOutput = endpoint.Relay.ReadGatewayOutput;
            }

            try { endpoint.Process = new OwnedProcess(start, endpoint.Label, Log, onOutput); }
            catch
            {
                endpoint.Stop();
                throw;
            }
            MarkGatewayAvailable(endpoint);
        }

        private static bool IsServiceStartError(Exception error)
        {
            return error is Win32Exception || error is IOException || error is InvalidOperationException ||
                error is UnauthorizedAccessException || error is SecurityException || error is SocketException;
        }

        private void MarkGatewayAvailable(Endpoint endpoint)
        {
            if (endpoint == endpoints[1])
                gatewayShouldHaveToken = true;
        }

        internal ServiceStatus[] GetStates()
        {
            return endpoints.Select(endpoint =>
            {
                bool owned;
                lock (lifecycle)
                    owned = endpoint.IsOwned;
                if (IsOnline(endpoint))
                    return owned ? ServiceStatus.Managed : ServiceStatus.Reused;
                if (owned)
                    return ServiceStatus.Unresponsive;
                return IsPortOccupied(endpoint) ? ServiceStatus.Occupied : ServiceStatus.Offline;
            }).ToArray();
        }

        private static bool IsOnline(Endpoint endpoint)
        {
            var request = (HttpWebRequest)WebRequest.Create(endpoint.HealthUrl);
            request.Proxy = null;
            request.AllowAutoRedirect = false;
            request.KeepAlive = false;
            request.Timeout = 850;
            request.ReadWriteTimeout = 850;
            try
            {
                using (var response = (HttpWebResponse)request.GetResponse())
                    return response.StatusCode == HttpStatusCode.OK;
            }
            catch (WebException error)
            {
                if (error.Response != null)
                    error.Response.Dispose();
                return false;
            }
        }

        private static bool IsPortOccupied(Endpoint endpoint)
        {
            try
            {
                // Include listeners on other local adapters without disturbing them.
                return IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()
                    .Any(listener => listener.Port == endpoint.Port);
            }
            catch (NetworkInformationException)
            {
                using (var probe = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp))
                {
                    probe.ExclusiveAddressUse = true;
                    try { probe.Bind(endpoint.BindAddress); }
                    catch (SocketException) { return true; }
                    return false;
                }
            }
        }

        private void StopOwned()
        {
            for (int i = endpoints.Length - 1; i >= 0; i--)
                endpoints[i].Stop();
        }

        public void Dispose()
        {
            lock (lifecycle)
            {
                if (disposed)
                    return;
                disposed = true;
                StopOwned();
            }
        }

        private sealed class Endpoint
        {
            internal readonly int Port;
            internal readonly string Label;
            internal readonly Uri HealthUrl;
            internal readonly IPEndPoint BindAddress;
            internal readonly string Script;
            internal readonly string Arguments;
            internal OwnedProcess Process;
            internal GatewayRelay Relay;

            internal Endpoint(int port, string healthPath, IPAddress bind, string script, string arguments)
            {
                Port = port;
                Label = port.ToString(CultureInfo.InvariantCulture);
                HealthUrl = new Uri(string.Format("http://127.0.0.1:{0}{1}", Label, healthPath));
                BindAddress = new IPEndPoint(bind, port);
                Script = script;
                Arguments = arguments;
            }

            internal bool IsOwned
            {
                get { return Process != null && Process.IsRunning; }
            }

            internal void Stop()
            {
                if (Relay != null)
                {
                    Relay.Dispose();
                    Relay = null;
                }
                if (Process == null)
                    return;
                Process.Dispose();
                Process = null;
            }
        }
    }

    internal sealed class ServiceStatus
    {
        internal static readonly ServiceStatus Managed = new ServiceStatus("在线", "在线 · 由托盘托管", true);
        internal static readonly ServiceStatus Reused = new ServiceStatus("在线", "在线 · 已接入现有服务", true);
        internal static readonly ServiceStatus Offline = new ServiceStatus("离线", "离线", false);
        internal static readonly ServiceStatus Occupied = new ServiceStatus("端口占用", "端口占用 · 健康检查未通过", false);
        internal static readonly ServiceStatus Unresponsive = new ServiceStatus("未就绪", "由托盘托管 · 服务未就绪", false);

        internal readonly string ShortText;
        internal readonly string Text;
        internal readonly bool Online;

        private ServiceStatus(string shortText, string text, bool online)
        {
            ShortText = shortText;
            Text = text;
            Online = online;
        }
    }

    internal sealed class LogBuffer
    {
        private const int Capacity = 180;
        private const int MaxLineLength = 1400;
        private static readonly Regex LinkToken = new Regex("(#token=)[^\\s]+", RegexOptions.IgnoreCase);
        private readonly Queue<string> lines = new Queue<string>(Capacity);

        internal void Add(string source, string line)
        {
            if (string.IsNullOrWhiteSpace(line))
                return;

            line = LinkToken.Replace(line, "$1（已隐藏）");
            if (line.Length > MaxLineLength)
                line = line.Substring(0, MaxLineLength) + "…";

            lock (lines)
            {
                if (lines.Count == Capacity)
                    lines.Dequeue();
                lines.Enqueue(string.Format("{0:HH:mm:ss}  [{1}]  {2}", DateTime.Now, source, line));
            }
        }

        internal string Read()
        {
            lock (lines)
                return string.Join(Environment.NewLine, lines);
        }
    }

    internal sealed class OwnedProcess : IDisposable
    {
        private readonly SafeFileHandle job;
        private readonly Process process;
        private readonly LogBuffer log;
        private readonly string label;
        private int stopping;

        internal OwnedProcess(ProcessStartInfo start, string label, LogBuffer log, Action<string> onOutput)
        {
            this.label = label;
            this.log = log;
            job = NativeJobs.CreateKillOnClose();
            process = new Process { StartInfo = start };
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
            {
                if (onOutput != null)
                    onOutput(args.Data);
                log.Add(label + " / 输出", args.Data);
            };
            process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args) { log.Add(label + " / 错误", args.Data); };
            bool started = false;
            try
            {
                started = process.Start();
                if (!started)
                    throw new InvalidOperationException("Node.js 进程未启动。");

                NativeJobs.Add(job, process.Handle);
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                log.Add(label, string.Format("已启动进程 PID {0}。", process.Id));
                process.Exited += delegate
                {
                    if (Volatile.Read(ref stopping) == 0)
                        log.Add(label, "服务进程已退出。");
                };
                process.EnableRaisingEvents = true;
            }
            catch
            {
                job.Dispose();
                try
                {
                    if (started && !process.HasExited)
                        process.Kill();
                }
                catch (InvalidOperationException) { }
                catch (Win32Exception error)
                {
                    log.Add(label, "清理未启动完成的进程失败。" + error.Message);
                }
                finally
                {
                    process.Dispose();
                }
                throw;
            }
        }

        internal bool IsRunning
        {
            get { return !process.HasExited; }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref stopping, 1) != 0)
                return;

            job.Dispose();
            try
            {
                if (process.WaitForExit(1800))
                    log.Add(label, "已停止托盘托管的服务。");
                else
                    log.Add(label, "已发送停止信号，等待进程退出超时。");
            }
            catch (SystemException error)
            {
                log.Add(label, "等待服务退出时出错。" + error.Message);
            }
            finally
            {
                process.Dispose();
            }
        }
    }

    internal static class NativeJobs
    {
        private const int ExtendedLimitInformation = 9;
        private const uint KillOnJobClose = 0x2000;

        internal static SafeFileHandle CreateKillOnClose()
        {
            SafeFileHandle handle = CreateJobObject(IntPtr.Zero, null);
            if (handle.IsInvalid)
            {
                var error = new Win32Exception(Marshal.GetLastWin32Error());
                handle.Dispose();
                throw error;
            }

            var limits = new JobLimits();
            limits.Basic.LimitFlags = KillOnJobClose;
            if (!SetInformationJobObject(handle, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))))
            {
                var error = new Win32Exception(Marshal.GetLastWin32Error());
                handle.Dispose();
                throw error;
            }
            return handle;
        }

        internal static void Add(SafeFileHandle job, IntPtr process)
        {
            if (!AssignProcessToJobObject(job, process))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "无法将 Node.js 加入托盘的 Windows Job Object。");
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicJobLimits
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobIoCounters
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JobLimits
        {
            public BasicJobLimits Basic;
            public JobIoCounters Io;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool SetInformationJobObject(SafeFileHandle job, int infoClass, ref JobLimits limits, uint size);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
    }

    internal static class Paths
    {
        internal static string Quote(string path)
        {
            return "\"" + path + "\"";
        }

        internal static bool IsAbsolute(string path)
        {
            return path.Length >= 3 && char.IsLetter(path[0]) && path[1] == ':' &&
                (path[2] == '\\' || path[2] == '/');
        }

        internal static string FindInDirectory(string directory, string file)
        {
            if (string.IsNullOrWhiteSpace(directory))
                return null;
            string path = Environment.ExpandEnvironmentVariables(directory.Trim().Trim('"'));
            if (!IsAbsolute(path))
                return null;
            try
            {
                string candidate = Path.Combine(path, file);
                return File.Exists(candidate) ? candidate : null;
            }
            catch (ArgumentException) { return null; }
        }

        internal static string FindOnPath(string file)
        {
            string path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            return path.Split(Path.PathSeparator).Select(directory => FindInDirectory(directory, file))
                .FirstOrDefault(candidate => candidate != null);
        }
    }

    internal static class NodeLocator
    {
        private const int InsufficientBuffer = 122;
        private const string CodexFamily = "OpenAI.Codex_2p2nqsd0c76g0";
        private const string CodexRelativeNode = @"app\resources\cua_node\bin\node.exe";
        private const string WindowsApps = @"C:\Program Files\WindowsApps";

        internal static string Find()
        {
            string path = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
            foreach (string directory in path.Split(Path.PathSeparator))
            {
                string node = InDirectory(directory, "node.exe");
                if (node != null)
                    return node;
            }

            var common = new[]
            {
                InDirectory(Environment.GetEnvironmentVariable("ProgramW6432"), @"nodejs\node.exe"),
                InDirectory(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"nodejs\node.exe"),
                InDirectory(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"nodejs\node.exe"),
                InDirectory(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\nodejs\node.exe"),
                InDirectory(Environment.GetEnvironmentVariable("NVM_SYMLINK"), "node.exe"),
                InDirectory(Environment.GetEnvironmentVariable("VOLTA_HOME"), @"bin\node.exe"),
                InDirectory(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Volta\bin\node.exe"),
                InDirectory(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), @"scoop\apps\nodejs\current\node.exe"),
                InDirectory(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), @"scoop\apps\nodejs-lts\current\node.exe")
            };
            string found = common.FirstOrDefault(candidate => candidate != null);
            if (found != null)
                return found;

            found = FindPackagedNode() ?? FindInRunningPackage("codex", @"app\resources\codex.exe")
                ?? FindInRunningPackage("node", CodexRelativeNode);
            if (found != null)
                return found;

            throw new FileNotFoundException("找不到 node.exe。请安装 Node.js，或确认 Codex 自带的 Node.js 可用。");
        }

        private static string InDirectory(string directory, string relativePath)
        {
            if (string.IsNullOrWhiteSpace(directory))
                return null;
            string expanded = Environment.ExpandEnvironmentVariables(directory.Trim().Trim('"'));
            try
            {
                if (!Path.IsPathRooted(expanded) || expanded.Length < 3 || expanded[1] == ':' && expanded[2] != '\\')
                    return null;
                string candidate = Path.Combine(expanded, relativePath);
                return File.Exists(candidate) ? candidate : null;
            }
            catch (ArgumentException) { return null; }
        }

        private static string FindPackagedNode()
        {
            var directories = new List<string>();
            try { directories.AddRange(Directory.GetDirectories(WindowsApps, "OpenAI.Codex_*")); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (SecurityException) { }

            try { directories.AddRange(RegisteredPackageDirectories()); }
            catch (EntryPointNotFoundException) { }

            return directories.Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderByDescending(PackageVersion)
                .Select(directory => InDirectory(directory, CodexRelativeNode))
                .FirstOrDefault(candidate => candidate != null);
        }

        private static Version PackageVersion(string directory)
        {
            string[] fields = Path.GetFileName(directory).Split('_');
            Version version;
            return fields.Length > 1 && Version.TryParse(fields[1], out version) ? version : new Version();
        }

        private static string[] RegisteredPackageDirectories()
        {
            uint count = 0;
            uint length = 0;
            int result = GetPackagesByPackageFamily(CodexFamily, ref count, IntPtr.Zero, ref length, IntPtr.Zero);
            if (result != InsufficientBuffer || count == 0)
                return new string[0];

            var directories = new List<string>();
            IntPtr names = Marshal.AllocHGlobal(checked((int)count * IntPtr.Size));
            IntPtr buffer = IntPtr.Zero;
            try
            {
                buffer = Marshal.AllocHGlobal(checked((int)length * sizeof(char)));
                if (GetPackagesByPackageFamily(CodexFamily, ref count, names, ref length, buffer) != 0)
                    return new string[0];

                for (int i = 0; i < count; i++)
                {
                    string fullName = Marshal.PtrToStringUni(Marshal.ReadIntPtr(names, i * IntPtr.Size));
                    uint pathLength = 0;
                    if (GetPackagePathByFullName(fullName, ref pathLength, null) != InsufficientBuffer)
                        continue;
                    var directory = new StringBuilder((int)pathLength);
                    if (GetPackagePathByFullName(fullName, ref pathLength, directory) == 0)
                        directories.Add(directory.ToString());
                }
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
                Marshal.FreeHGlobal(names);
            }
            return directories.ToArray();
        }

        private static string FindInRunningPackage(string processName, string relativeExecutable)
        {
            string found = null;
            string suffix = "\\" + relativeExecutable;
            foreach (Process process in Process.GetProcessesByName(processName))
            {
                using (process)
                {
                    if (found != null)
                        continue;
                    try
                    {
                        string file = process.MainModule.FileName;
                        if (file.StartsWith(Path.Combine(WindowsApps, "OpenAI.Codex_"), StringComparison.OrdinalIgnoreCase) &&
                            file.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                            found = InDirectory(file.Substring(0, file.Length - suffix.Length), CodexRelativeNode);
                    }
                    catch (Win32Exception) { }
                    catch (InvalidOperationException) { }
                }
            }
            return found;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int GetPackagesByPackageFamily(string family, ref uint count,
            IntPtr packageFullNames, ref uint bufferLength, IntPtr buffer);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int GetPackagePathByFullName(string fullName, ref uint pathLength, StringBuilder path);
    }

    internal sealed class ConnectionWindow : Form
    {
        private static readonly Color Paper = Color.FromArgb(249, 247, 254);
        private static readonly Color Ink = Color.FromArgb(40, 31, 62);
        private static readonly Color Muted = Color.FromArgb(92, 80, 116);
        private static readonly Color Purple = Color.FromArgb(102, 59, 189);
        private static readonly Color Green = Color.FromArgb(28, 106, 72);

        private readonly Font bodyFont = new Font("Microsoft YaHei UI", 9F);
        private readonly Font strongFont = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold);
        private readonly Font headingFont = new Font("Microsoft YaHei UI", 11F, FontStyle.Bold);
        private readonly Font monoFont = new Font("Consolas", 9.5F);
        private readonly Label daemonState;
        private readonly Label gatewayState;
        private readonly Label tailscaleState;
        private readonly Label firewallState;
        private readonly TextBox remoteLink;
        private readonly ListBox linksList;
        private readonly Label activity;
        private readonly TextBox log;
        private readonly Button copyRemote;
        private readonly Button copyLan;
        private readonly Button tailscaleButton;
        private readonly Button firewallButton;
        private readonly Button resetButton;
        private string tailscaleAction = "安装 / 登录 Tailscale";
        private bool tailscaleBusy;
        private string[] links = new string[0];

        internal ConnectionWindow(Icon icon, EventHandler openChat, EventHandler copyRemoteLink,
            EventHandler setUpTailscale, EventHandler allowFirewall, EventHandler resetToken)
        {
            Text = "星语三人群聊 · 手机连接";
            Icon = icon;
            Font = bodyFont;
            ForeColor = Ink;
            BackColor = Paper;
            AutoScaleMode = AutoScaleMode.Dpi;
            AutoScaleDimensions = new SizeF(96, 96);
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(704, 491);
            MinimumSize = new Size(644, 502);
            MaximizeBox = false;
            Padding = new Padding(14);

            var tabs = new TabControl { Dock = DockStyle.Fill };
            var connectionTab = new TabPage("手机连接") { BackColor = Paper, Padding = new Padding(15) };
            var logTab = new TabPage("运行日志") { BackColor = Paper, Padding = new Padding(15) };
            tabs.TabPages.Add(connectionTab);
            tabs.TabPages.Add(logTab);
            Controls.Add(tabs);

            var content = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 6,
                Margin = Padding.Empty
            };
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            content.RowStyles.Add(new RowStyle(SizeType.Absolute, 60));
            content.RowStyles.Add(new RowStyle(SizeType.Absolute, 64));
            content.RowStyles.Add(new RowStyle(SizeType.Absolute, 76));
            content.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            content.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
            content.RowStyles.Add(new RowStyle(SizeType.Absolute, 42));
            connectionTab.Controls.Add(content);

            var statusCards = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            statusCards.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50F));
            statusCards.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50F));
            statusCards.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            statusCards.Controls.Add(MakeStatusCard("本地控制 · 19305", new Padding(0, 0, 5, 0), out daemonState), 0, 0);
            statusCards.Controls.Add(MakeStatusCard("星语 v3 网关 · 19330", new Padding(5, 0, 0, 0), out gatewayState), 1, 0);
            content.Controls.Add(statusCards, 0, 0);

            var tailscaleRow = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 2, RowCount = 1,
                Margin = new Padding(0, 8, 0, 2),
                BackColor = Color.FromArgb(239, 231, 253)
            };
            tailscaleRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            tailscaleRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            tailscaleRow.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
            tailscaleRow.Controls.Add(MakeStatusCard("异地通道 (Tailscale)", Padding.Empty, out tailscaleState), 0, 0);
            tailscaleButton = MakeButton(tailscaleAction, false);
            tailscaleButton.MinimumSize = new Size(158, 32);
            tailscaleButton.Margin = new Padding(5, 11, 9, 0);
            tailscaleButton.Anchor = AnchorStyles.Top | AnchorStyles.Right;
            tailscaleButton.Click += setUpTailscale;
            tailscaleRow.Controls.Add(tailscaleButton, 1, 0);
            content.Controls.Add(tailscaleRow, 0, 1);

            TableLayoutPanel remote = MakeLinkSection("异地安全链接（4G/5G / 不同 Wi-Fi 可用）", 32);
            remoteLink = new TextBox
            {
                Dock = DockStyle.Fill, ReadOnly = true, BackColor = Color.White,
                ForeColor = Ink, Font = monoFont, Margin = new Padding(0, 4, 0, 0),
                AccessibleName = "异地安全链接", Text = "正在读取异地链接…"
            };
            remote.Controls.Add(remoteLink, 0, 1);
            copyRemote = MakeButton("复制异地链接", true);
            copyRemote.Enabled = false;
            copyRemote.Margin = new Padding(9, 0, 0, 0);
            copyRemote.Click += copyRemoteLink;
            remote.Controls.Add(copyRemote, 1, 1);
            content.Controls.Add(remote, 0, 2);

            TableLayoutPanel lan = MakeLinkSection("局域网链接（同一 Wi-Fi 可用）", 0);
            linksList = new ListBox
            {
                Dock = DockStyle.Fill,
                BackColor = Color.White,
                ForeColor = Ink,
                IntegralHeight = false,
                HorizontalScrollbar = true,
                Font = monoFont,
                Margin = Padding.Empty,
                AccessibleName = "局域网链接"
            };
            lan.Controls.Add(linksList, 0, 1);
            copyLan = MakeButton("复制局域网链接", false);
            copyLan.Enabled = false;
            copyLan.Margin = new Padding(9, 0, 0, 0);
            copyLan.Anchor = AnchorStyles.Top;
            copyLan.Click += CopyLanLink;
            linksList.SelectedIndexChanged += delegate { copyLan.Enabled = linksList.SelectedIndex >= 0; };
            linksList.DoubleClick += CopyLanLink;
            lan.Controls.Add(copyLan, 1, 1);
            content.Controls.Add(lan, 0, 3);

            var actions = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                Margin = Padding.Empty,
                Padding = new Padding(0, 7, 0, 0),
                WrapContents = false
            };
            Button open = MakeButton("打开电脑群聊", false);
            open.Click += openChat;
            resetButton = MakeButton("重置密钥", false);
            resetButton.AutoSizeMode = AutoSizeMode.GrowAndShrink;
            resetButton.MinimumSize = new Size(86, 32);
            resetButton.Click += resetToken;
            activity = new Label { AutoSize = true, ForeColor = Muted, Margin = new Padding(3, 8, 0, 0) };
            actions.Controls.Add(open);
            actions.Controls.Add(resetButton);
            actions.Controls.Add(activity);
            content.Controls.Add(actions, 0, 4);

            var firewall = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                WrapContents = false,
                BackColor = Color.FromArgb(241, 235, 252),
                Margin = Padding.Empty,
                Padding = new Padding(6, 5, 0, 0)
            };
            firewallButton = MakeButton("一键放行防火墙 (仅限局域网 + Tailscale)", false);
            firewallButton.Click += allowFirewall;
            firewallState = new Label
            {
                AutoSize = true,
                Text = "防火墙 · 正在检测…",
                ForeColor = Muted,
                Margin = new Padding(0, 8, 0, 0)
            };
            firewall.Controls.Add(firewallButton);
            firewall.Controls.Add(firewallState);
            content.Controls.Add(firewall, 0, 5);

            log = new TextBox
            {
                Dock = DockStyle.Fill,
                Multiline = true,
                ReadOnly = true,
                WordWrap = false,
                ScrollBars = ScrollBars.Both,
                BackColor = Color.White,
                ForeColor = Ink,
                Font = monoFont,
                AccessibleName = "后台服务运行日志",
                Text = "等待后台服务输出…"
            };
            logTab.Controls.Add(log);
        }

        private TableLayoutPanel MakeLinkSection(string title, int bodyHeight)
        {
            var section = new TableLayoutPanel
            {
                Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 2,
                Margin = new Padding(0, 4, 0, 0), Padding = new Padding(0, 4, 0, 0)
            };
            section.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            section.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            section.RowStyles.Add(new RowStyle(SizeType.Absolute, 27));
            section.RowStyles.Add(bodyHeight == 0 ? new RowStyle(SizeType.Percent, 100F) : new RowStyle(SizeType.Absolute, bodyHeight));
            var heading = new Label { AutoSize = true, Text = title, Font = headingFont, Margin = Padding.Empty };
            section.Controls.Add(heading, 0, 0);
            section.SetColumnSpan(heading, 2);
            return section;
        }

        private Panel MakeStatusCard(string title, Padding margin, out Label status)
        {
            var card = new Panel { Dock = DockStyle.Fill, Margin = margin, BackColor = Color.FromArgb(239, 231, 253) };
            var text = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1, RowCount = 2,
                Padding = new Padding(11, 8, 4, 0)
            };
            text.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            text.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            text.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            text.Controls.Add(new Label { AutoSize = true, Text = title, Font = strongFont, Margin = new Padding(0, 0, 0, 4) }, 0, 0);
            status = new Label { Dock = DockStyle.Fill, AutoEllipsis = true, Text = "正在检测…", ForeColor = Muted, Margin = Padding.Empty };
            text.Controls.Add(status, 0, 1);
            card.Controls.Add(text);
            return card;
        }

        private Button MakeButton(string title, bool primary)
        {
            var button = new Button
            {
                Text = title,
                Font = strongFont,
                AutoSize = true,
                MinimumSize = new Size(116, 32),
                Padding = new Padding(8, 0, 8, 0),
                Margin = new Padding(0, 0, 9, 0),
                FlatStyle = FlatStyle.Flat,
                BackColor = primary ? Purple : Color.White,
                ForeColor = primary ? Color.White : Purple,
                UseVisualStyleBackColor = false
            };
            button.FlatAppearance.BorderSize = primary ? 0 : 1;
            button.FlatAppearance.BorderColor = Color.FromArgb(201, 179, 233);
            button.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(84, 44, 166) : Color.FromArgb(242, 235, 254);
            return button;
        }

        internal void UpdateState(ConnectionState state, string logText)
        {
            ShowStatus(daemonState, state.Statuses[0]);
            ShowStatus(gatewayState, state.Statuses[1]);
            TailscaleStatus tailscale = state.Tailscale;
            bool running = tailscale.Online || tailscale.BackendState == "Running";
            tailscaleState.Text = tailscale.Online
                ? "在线 (" + tailscale.IPv4 + ")" + (tailscale.DnsName == null ? string.Empty : " · " + tailscale.DnsName)
                : running ? "已连接，等待 IPv4 地址"
                : tailscale.Installed ? "已安装，等待登录（点右侧按钮打开登录）" : "未安装（点击右侧按钮一键安装）";
            tailscaleState.ForeColor = tailscale.Online ? Green : Muted;
            tailscaleAction = running ? "打开 Tailscale 面板" : "安装 / 登录 Tailscale";
            SetTailscaleBusy(tailscaleBusy);
            ShowRemoteLink(state.RemoteLink, tailscale.Online ? "等待手机网关生成密钥…" : "电脑和手机加入同一个 Tailscale 网络后可用");
            if (state.LanLinks != null)
                ShowLanLinks(state.LanLinks);
            if (state.Firewall != null)
            {
                firewallState.Text = "防火墙 · " + state.Firewall;
                firewallState.ForeColor = state.Firewall == "已放行" ? Green : Muted;
            }

            if (logText.Length != 0 && logText != log.Text && log.SelectionLength == 0)
            {
                log.Text = logText;
                log.SelectionStart = log.TextLength;
                log.ScrollToCaret();
            }
        }

        private static void ShowStatus(Label label, ServiceStatus status)
        {
            label.Text = status.Text;
            label.ForeColor = status.Online ? Green : Muted;
        }

        internal void SetBusy(bool busy)
        {
            resetButton.Enabled = !busy;
            if (busy || activity.Text == "正在检查后台服务…")
                ShowActivity(busy ? "正在检查后台服务…" : string.Empty);
        }

        internal void SetTailscaleBusy(bool busy)
        {
            tailscaleBusy = busy;
            tailscaleButton.Enabled = !busy;
            tailscaleButton.Text = busy ? "处理中，请稍候…" : tailscaleAction;
        }

        internal void SetFirewallBusy(bool busy)
        {
            firewallButton.Enabled = !busy;
            firewallButton.Text = busy ? "等待 Windows 防火墙授权…" : "一键放行防火墙 (仅限局域网 + Tailscale)";
        }

        internal void ShowActivity(string message)
        {
            activity.Text = message;
        }

        internal void ClearLinks()
        {
            ShowRemoteLink(null, "正在重置密钥…");
            ShowLanLinks(new string[0]);
        }

        private void ShowRemoteLink(string link, string placeholder)
        {
            string text = link ?? placeholder;
            if (remoteLink.Text != text)
            {
                remoteLink.Text = text;
                remoteLink.SelectionStart = 0;
            }
            copyRemote.Enabled = link != null;
        }

        private void ShowLanLinks(string[] updated)
        {
            if (links.SequenceEqual(updated))
                return;
            string selected = linksList.SelectedItem as string;
            links = updated;
            linksList.BeginUpdate();
            try
            {
                linksList.Items.Clear();
                linksList.Items.AddRange(links);
                if (links.Length > 0)
                    linksList.SelectedIndex = Math.Max(0, Array.IndexOf(links, selected));
            }
            finally { linksList.EndUpdate(); }
        }

        private void CopyLanLink(object sender, EventArgs args)
        {
            string selected = linksList.SelectedItem as string;
            if (selected == null)
                return;

            try
            {
                Clipboard.SetText(selected);
                ShowActivity("已复制局域网链接");
            }
            catch (ExternalException)
            {
                MessageBox.Show(this, "剪贴板暂时不可用，请稍后再试。", Program.Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs args)
        {
            if (args.CloseReason == CloseReason.UserClosing)
            {
                args.Cancel = true;
                Hide();
            }
            base.OnFormClosing(args);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (disposing)
            {
                monoFont.Dispose();
                headingFont.Dispose();
                strongFont.Dispose();
                bodyFont.Dispose();
            }
        }
    }

    internal static class StarIcon
    {
        internal static Icon Create()
        {
            using (var bitmap = new Bitmap(32, 32, PixelFormat.Format32bppArgb))
            using (Graphics g = Graphics.FromImage(bitmap))
            using (var tile = new GraphicsPath())
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                tile.AddArc(1, 1, 13, 13, 180, 90);
                tile.AddArc(18, 1, 13, 13, 270, 90);
                tile.AddArc(18, 18, 13, 13, 0, 90);
                tile.AddArc(1, 18, 13, 13, 90, 90);
                tile.CloseFigure();

                using (var background = new LinearGradientBrush(new Rectangle(1, 1, 30, 30),
                    Color.FromArgb(151, 97, 240), Color.FromArgb(55, 22, 120), 65F))
                using (var outline = new Pen(Color.FromArgb(195, 203, 165, 255), 0.8F))
                using (var glow = new SolidBrush(Color.FromArgb(105, 207, 169, 255)))
                using (var orbit = new Pen(Color.FromArgb(105, 232, 207, 255), 0.9F))
                {
                    g.FillPath(background, tile);
                    g.DrawPath(outline, tile);
                    g.FillEllipse(glow, 8, 8, 16, 16);
                    g.DrawArc(orbit, 5, 5, 22, 22, 117, 157);
                    g.DrawArc(orbit, 5, 5, 22, 22, 303, 98);
                }

                Sparkle(g, 15.7F, 15.7F, 9.4F, Color.White);
                Sparkle(g, 24.3F, 7.7F, 3.2F, Color.FromArgb(239, 217, 255));
                Sparkle(g, 7.6F, 24.1F, 2.6F, Color.FromArgb(218, 187, 255));

                IntPtr handle = bitmap.GetHicon();
                try
                {
                    using (Icon generated = Icon.FromHandle(handle))
                        return (Icon)generated.Clone();
                }
                finally { DestroyIcon(handle); }
            }
        }

        private static void Sparkle(Graphics graphics, float x, float y, float radius, Color color)
        {
            float bend = radius * 0.19F;
            using (var star = new GraphicsPath())
            using (var paint = new SolidBrush(color))
            {
                star.AddBezier(x, y - radius, x + bend, y - bend, x + bend, y - bend, x + radius, y);
                star.AddBezier(x + radius, y, x + bend, y + bend, x + bend, y + bend, x, y + radius);
                star.AddBezier(x, y + radius, x - bend, y + bend, x - bend, y + bend, x - radius, y);
                star.AddBezier(x - radius, y, x - bend, y - bend, x - bend, y - bend, x, y - radius);
                star.CloseFigure();
                graphics.FillPath(paint, star);
            }
        }

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr handle);
    }
}
