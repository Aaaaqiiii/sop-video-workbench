using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Win32.SafeHandles;

internal sealed class HostConfig
{
    internal const string ServiceName = "PumpSopLanHost";
    // HTTP(S) bad ports from https://fetch.spec.whatwg.org/#port-blocking (0 is outside our range).
    private static readonly int[] BrowserBlockedPorts = {
        1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
        87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
        139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
        540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
        2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
        6679, 6697, 10080
    };
    internal static readonly string SettingsRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PumpSopLan");
    internal static readonly string SettingsPath = Path.Combine(SettingsRoot, "host.xml");
    internal string Address, DataDir, TlsId, Pfx, AllowedPublicNetwork;
    internal int Port;
    internal bool AutoStart;
    internal bool Https { get { return !String.IsNullOrEmpty(TlsId) || !String.IsNullOrEmpty(Pfx); } }
    internal string PublicUrl { get { return (Https ? "https://" : "http://") + Address + ":" + Port; } }
    internal string LocalUrl { get { return "http://127.0.0.1:" + Port; } }

    internal static HostConfig Defaults()
    {
        var adapter = Adapter.List().FirstOrDefault();
        return new HostConfig { Address = adapter == null ? "" : adapter.Address, Port = 4320,
            DataDir = Path.Combine(SettingsRoot, "data"), AutoStart = true };
    }
    internal static HostConfig Read(string path)
    {
        return FromXml(ReadXml(path));
    }
    internal static XElement ReadXml(string path)
    {
        var settings = new XmlReaderSettings { XmlResolver = null, DtdProcessing = DtdProcessing.Prohibit, MaxCharactersInDocument = 65536 };
        using (var reader = XmlReader.Create(path,settings)) return XElement.Load(reader);
    }
    internal static HostConfig FromXml(XElement x)
    {
        return new HostConfig { Address = (string)x.Element("Address"), Port = (int)x.Element("Port"),
            DataDir = (string)x.Element("DataDir"), TlsId = (string)x.Element("TlsId"), Pfx = (string)x.Element("Pfx"),
            AllowedPublicNetwork = (string)x.Element("AllowedPublicNetwork"), AutoStart = (bool?)x.Element("AutoStart") ?? true };
    }
    internal XElement Xml()
    {
        return new XElement("Host", new XElement("Address", Address), new XElement("Port", Port),
            new XElement("DataDir", DataDir), new XElement("AutoStart", AutoStart),
            String.IsNullOrEmpty(AllowedPublicNetwork) ? null : new XElement("AllowedPublicNetwork", AllowedPublicNetwork),
            String.IsNullOrEmpty(TlsId) ? null : new XElement("TlsId", TlsId),
            String.IsNullOrEmpty(Pfx) ? null : new XElement("Pfx", Pfx));
    }
    internal void Validate(bool foreground)
    {
        IPAddress ip;
        if (!IPAddress.TryParse(Address, out ip) || ip.AddressFamily != AddressFamily.InterNetwork ||
            !(foreground && Address == "127.0.0.1") && !Adapter.List().Any(n => n.Address == Address))
            throw new InvalidOperationException("所选 IPv4 地址当前不可用。请检查网线或 Wi-Fi，然后重新选择网卡。");
        if (Port < 1 || Port > 65535) throw new InvalidOperationException("端口应在 1 至 65535 之间。");
        if (Array.IndexOf(BrowserBlockedPorts, Port) >= 0)
            throw new InvalidOperationException("浏览器限制访问端口 " + Port + "。请改用空闲端口，例如 4320，然后重新上线。");
        if (String.IsNullOrWhiteSpace(DataDir) || !Regex.IsMatch(DataDir, @"^[A-Za-z]:[\\/]"))
            throw new InvalidOperationException("请选择本机磁盘上的绝对数据目录。");
        DataDir = Path.GetFullPath(DataDir).TrimEnd(Path.DirectorySeparatorChar);
        if (!String.IsNullOrEmpty(TlsId) && !Regex.IsMatch(TlsId, "^[a-f0-9]{32}$"))
            throw new InvalidDataException("保存的证书编号无效，请重新选择证书。");
    }
    internal string PrivateFile(string extension) { return Path.Combine(SettingsRoot, "private", TlsId + extension); }
    internal static string Protect(string value)
    {
        return Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(value ?? ""), null, DataProtectionScope.LocalMachine));
    }
    internal static string Unprotect(string encoded)
    {
        return Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(encoded), null, DataProtectionScope.LocalMachine));
    }

    internal bool? Bootstrap()
    {
        try {
            var request = (HttpWebRequest)WebRequest.Create(LocalUrl + "/api/auth/status");
            request.Proxy = null; request.Timeout = 650; request.ReadWriteTimeout = 650;
            request.AllowAutoRedirect = false; request.KeepAlive = false;
            using (var response = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream())) {
                var body = reader.ReadToEnd();
                if (!Regex.IsMatch(body, @"""lanDeployment""\s*:\s*true") || !Regex.IsMatch(body, @"""local""\s*:\s*true")) return null;
                var state = Regex.Match(body, @"""setupRequired""\s*:\s*(true|false)");
                return state.Success ? (bool?)(state.Groups[1].Value == "true") : null;
            }
        } catch (WebException) { return null; } catch (IOException) { return null; }
    }
}

internal sealed class Adapter
{
    internal string Name, Address, Label;
    internal int Index;
    internal bool Gateway;
    internal string PublicNetwork(out string label)
    {
        label = null;
        using (var query = new ManagementObjectSearcher(@"root\StandardCimv2", "SELECT Name, InstanceID, NetworkCategory FROM MSFT_NetConnectionProfile WHERE InterfaceIndex=" + Index))
        using (var rows = query.Get()) {
            foreach (ManagementObject row in rows) {
                label = Convert.ToString(row["Name"]);
                if (Convert.ToUInt32(row["NetworkCategory"]) != 0) return null;
                var id = Convert.ToString(row["InstanceID"]);
                if (!String.IsNullOrEmpty(id)) return id;
            }
        }
        throw new InvalidOperationException("未能确认所选网卡的 Windows 网络配置，请等待网络连接完成后重试。");
    }
    public override string ToString() { return (String.IsNullOrEmpty(Label) || Label == Name ? Name : Label + " · " + Name) + "    " + Address; }
    internal static Adapter[] List()
    {
        return NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
            .SelectMany(n => n.GetIPProperties().UnicastAddresses
                .Where(ip => ip.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(ip.Address))
                .Select(ip => new Adapter { Name = n.Name, Address = ip.Address.ToString(), Index = n.GetIPProperties().GetIPv4Properties().Index, Gateway = n.GetIPProperties().GatewayAddresses.Count != 0 }))
            .OrderByDescending(n => n.Gateway).ThenBy(n => n.Name).ToArray();
    }
}

// Closing the handle also stops ffmpeg, Python and any other descendants.
internal sealed class ProcessJob : SafeHandleZeroOrMinusOneIsInvalid
{
    private ProcessJob() : base(true) { }
    [StructLayout(LayoutKind.Sequential)] private struct BasicLimits {
        public long PerProcessTime, PerJobTime; public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet; public uint ActiveProcesses; public UIntPtr Affinity;
        public uint Priority, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] private struct ExtendedLimits {
        public BasicLimits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern ProcessJob CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetInformationJobObject(ProcessJob job, int type, ref ExtendedLimits limits, uint length);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool AssignProcessToJobObject(ProcessJob job, IntPtr process);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    protected override bool ReleaseHandle() { return CloseHandle(handle); }
    internal static ProcessJob Create()
    {
        var job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits();
        limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (job.IsInvalid || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) {
            int error = Marshal.GetLastWin32Error(); job.Dispose(); throw new Win32Exception(error);
        }
        return job;
    }
    internal void Attach(Process process)
    {
        if (!AssignProcessToJobObject(this, process.Handle)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}

internal sealed class NodeHost : IDisposable
{
    private readonly HostConfig config;
    private readonly string root;
    private ProcessJob job;
    private FileStream dataLock;
    private DirectoryPins pins;
    internal Process Child;
    private readonly object logLock = new object();
    internal NodeHost(HostConfig settings, string installRoot) { config = settings; root = Path.GetFullPath(installRoot); }
    internal static string NodePath(string installRoot) { return Path.Combine(installRoot, @"runtime\node.exe"); }
    private static string Required(string path)
    {
        if (!File.Exists(path)) throw new FileNotFoundException("安装文件缺失，请重新安装软件。", path);
        return path;
    }
    internal void Log(string message)
    {
        if (String.IsNullOrEmpty(message)) return;
        lock (logLock) {
            try {
                var path = Path.Combine(config.DataDir, "host.log");
                if (File.Exists(path) && new FileInfo(path).Length >= 1024 * 1024) {
                    File.Copy(path, path + ".1", true); File.WriteAllText(path, "");
                }
                File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + message + Environment.NewLine, Encoding.UTF8);
            } catch (IOException) {} catch (UnauthorizedAccessException) {}
        }
    }
    internal void Start(bool foreground)
    {
        config.Validate(foreground);
        if (foreground) Directory.CreateDirectory(config.DataDir);
        else {
            pins = new DirectoryPins(); pins.Hold(config.DataDir);
            Deployment.CheckDataAccess(config.DataDir);
        }
        bool existing=DataMigration.HasDatabase(config.DataDir,true);
        if (!existing) {
            if (foreground) DataMigration.MarkNew(config.DataDir);
            else DataMigration.RequirePendingStart(config.DataDir);
        }
        try { dataLock = File.Open(Path.Combine(config.DataDir, "host.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException ex) { throw new InvalidOperationException("该数据目录正在被另一工作台使用，请先下线原服务或另选目录。", ex); }
        string index = Required(Path.Combine(root, @"app-4318\server\index.mjs"));
        var info = new ProcessStartInfo(Required(NodePath(root)), "\"" + index + "\"") {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true,
            RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        var env = info.EnvironmentVariables;
        env["SOP_LAN_DEPLOYMENT"] = "1"; env["SOP_LISTEN_HOST"] = config.Address;
        env["SOP_PORT"] = config.Port.ToString(CultureInfo.InvariantCulture);
        env["SOP_DATA_DIR"] = config.DataDir; env["SOP_PUBLIC_URL"] = config.PublicUrl;
        env["SOP_IMAGE_PYTHON"] = Required(Path.Combine(root, @"work\realesrnet\python\python.exe"));
        env["SOP_FFMPEG"] = Required(Path.Combine(root, @"work\lib_nodes\decoder\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v9.0.2.exe"));
        env["PYTHONDONTWRITEBYTECODE"] = "1";
        if (!String.IsNullOrEmpty(config.TlsId)) {
            env["SOP_TLS_PFX"] = Required(config.PrivateFile(".pfx"));
            env["SOP_TLS_PASSPHRASE"] = HostConfig.Unprotect(File.ReadAllText(config.PrivateFile(".key")));
        } else if (foreground && !String.IsNullOrEmpty(config.Pfx)) {
            env["SOP_TLS_PFX"] = Required(config.Pfx);
        } else {
            env.Remove("SOP_TLS_PFX"); env.Remove("SOP_TLS_PASSPHRASE");
        }
        // Probe both exact endpoints before starting to avoid reporting another installation as ready.
        foreach (string address in new[] { "127.0.0.1", config.Address }.Distinct()) {
            var socket = new TcpListener(IPAddress.Parse(address), config.Port);
            try { socket.ExclusiveAddressUse = true; socket.Start(); }
            catch (SocketException ex) { throw new InvalidOperationException("无法使用 " + address + ":" + config.Port + "，请检查网卡或选择空闲端口。", ex); }
            finally { socket.Stop(); }
        }
        try {
            if (existing) DataMigration.Verify(NodePath(root),Required(Path.Combine(root,"verify-data.mjs")),config.DataDir,true);
            job = ProcessJob.Create(); Child = new Process { StartInfo = info };
            Child.OutputDataReceived += (s,e) => Log(e.Data); Child.ErrorDataReceived += (s,e) => Log(e.Data);
            Child.Start(); job.Attach(Child);
            Child.BeginOutputReadLine(); Child.BeginErrorReadLine();
            for (int i=0; i < 100; i++) {
                if (Child.HasExited) throw new InvalidOperationException("服务器启动失败，请检查端口、HTTPS 证书与运行日志。");
                if (config.Bootstrap().HasValue) {
                    DataMigration.MarkInitialized(config.DataDir);
                    Log("服务上线 " + config.PublicUrl); return;
                }
                Thread.Sleep(110);
            }
            throw new System.TimeoutException("等待服务启动超时，请查看数据目录内的 host.log。");
        } catch { Dispose(); throw; }
    }
    public void Dispose()
    {
        if (job != null) { job.Dispose(); job = null; }
        if (Child != null) {
            try { if (!Child.HasExited) Child.Kill(); Child.WaitForExit(); } catch (InvalidOperationException) {}
            Child.Dispose(); Child = null;
        }
        if (dataLock != null) { dataLock.Dispose(); dataLock = null; }
        if (pins != null) { pins.Dispose(); pins = null; }
    }
}

internal sealed class HostService : ServiceBase
{
    private NodeHost host;
    private volatile bool stopping;
    private Timer networkTimer;
    private HostConfig cfg;
    private int checking;
    internal HostService() { ServiceName = HostConfig.ServiceName; CanShutdown = true; AutoLog = false; }
    protected override void OnStart(string[] arguments)
    {
        cfg = HostConfig.Read(HostConfig.SettingsPath);
        host = new NodeHost(cfg, AppDomain.CurrentDomain.BaseDirectory);
        try {
            RequestAdditionalTime(30000);
            // Network profile discovery may finish after SCM starts delayed automatic services.
            for (var i=0; !AllowedNetwork(); i++) {
                if (i == 15) throw new InvalidOperationException("网卡未准备好或已切换至未经确认的公用网络。");
                Thread.Sleep(650);
            }
            host.Start(false);
            host.Child.Exited += (s,e) => {
                if (!stopping) { host.Log("服务器意外退出，Windows 将按恢复策略重新启动。"); Environment.Exit(1); }
            };
            host.Child.EnableRaisingEvents = true;
            networkTimer = new Timer(MonitorNetwork,null,2000,2000);
            NetworkChange.NetworkAddressChanged += Changed;
        } catch (Exception ex) { ExitCode = 1064; host.Log("上线失败：" + ex.Message); host.Dispose(); throw; }
    }
    private bool AllowedNetwork()
    {
        try {
            var adapter = Adapter.List().FirstOrDefault(a => a.Address == cfg.Address);
            if (adapter == null) return false;
            string label; string profile = adapter.PublicNetwork(out label);
            return profile == null || profile == cfg.AllowedPublicNetwork;
        } catch { return false; }
    }
    private void Changed(object sender, EventArgs args) { MonitorNetwork(null); }
    private void MonitorNetwork(object ignored)
    {
        if (stopping || Interlocked.Exchange(ref checking,1) != 0) return;
        try {
            if (!AllowedNetwork() && !stopping) {
                host.Log("已断开原网卡或切换至未经确认的公用网络，停止监听。");
                Environment.Exit(1); // The process job closes immediately. SCM retries when the network returns.
            }
        } finally { Interlocked.Exchange(ref checking,0); }
    }
    protected override void OnStop()
    {
        stopping = true; NetworkChange.NetworkAddressChanged -= Changed;
        if (networkTimer != null) networkTimer.Dispose();
        if (host != null) host.Dispose();
    }
    protected override void OnShutdown() { OnStop(); }
}
