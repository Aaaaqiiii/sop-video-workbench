using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Xml.Linq;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

[assembly: System.Reflection.AssemblyTitle("工序教学视频制作工作台 · 部署中心")]
[assembly: System.Reflection.AssemblyProduct("工序教学视频制作工作台")]
[assembly: System.Reflection.AssemblyVersion("1.1.1.0")]

// Keep each directory at its verified path while performing privileged filesystem operations.
internal sealed class DirectoryPins : IDisposable
{
    private readonly List<SafeFileHandle> handles = new List<SafeFileHandle>();
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr acl, uint creation, uint flags, IntPtr template);
    internal void Hold(string path)
    {
        var chain = new Stack<DirectoryInfo>();
        for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent) chain.Push(dir);
        foreach (var dir in chain) {
            if (!dir.Exists) break;
            var handle = CreateFile(dir.FullName,0,3,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
            if (handle.IsInvalid) { int error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error); }
            handles.Add(handle);
            if ((File.GetAttributes(dir.FullName) & FileAttributes.ReparsePoint) != 0)
                throw new InvalidOperationException("数据目录不能经过目录链接：" + dir.FullName);
        }
    }
    public void Dispose() { foreach (var h in handles) h.Dispose(); handles.Clear(); }
}

internal static class Deployment
{
    internal static readonly string InstallRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PumpSopWorkbench");
    private const string RuleName = "PumpSopLanHost - local subnet";
    private static SecurityIdentifier Sid(WellKnownSidType id) { return new SecurityIdentifier(id, null); }
    private static readonly SecurityIdentifier Admin = Sid(WellKnownSidType.BuiltinAdministratorsSid);
    private static readonly SecurityIdentifier SystemAccount = Sid(WellKnownSidType.LocalSystemSid);
    private static readonly SecurityIdentifier LocalService = Sid(WellKnownSidType.LocalServiceSid);
    private static readonly SecurityIdentifier TrustedInstaller = new SecurityIdentifier("S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464");
    internal static bool Elevated { get { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); } }
    internal static void CheckInstall()
    {
        if (!String.Equals(Application.ExecutablePath, Path.Combine(InstallRoot, "SopHost.exe"), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("请先运行安装程序，再从开始菜单打开部署中心。");
        NoLinks(InstallRoot);
    }
    private static bool Inside(string path, string dir)
    {
        return String.Equals(path, dir, StringComparison.OrdinalIgnoreCase) ||
            path.StartsWith(dir.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase);
    }
    private static void NoLinks(string path)
    {
        for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent)
            if (dir.Exists && (dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new InvalidOperationException("请选择直接位于本机磁盘上的目录，路径中含有目录链接：" + dir.FullName);
    }
    private static DirectorySecurity Permissions(FileSystemRights serviceRights, bool publicRead)
    {
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false); acl.SetOwner(Admin);
        var inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;
        foreach (var identity in new[] { Admin, SystemAccount })
            acl.AddAccessRule(new FileSystemAccessRule(identity, FileSystemRights.FullControl, inherit, PropagationFlags.None, AccessControlType.Allow));
        acl.AddAccessRule(new FileSystemAccessRule(LocalService, serviceRights, inherit, PropagationFlags.None, AccessControlType.Allow));
        if (publicRead) acl.AddAccessRule(new FileSystemAccessRule(Sid(WellKnownSidType.BuiltinUsersSid), FileSystemRights.ReadAndExecute, inherit, PropagationFlags.None, AccessControlType.Allow));
        return acl;
    }
    private static bool Trusted(IdentityReference identity) { return identity.Equals(Admin) || identity.Equals(SystemAccount) || identity.Equals(TrustedInstaller); }
    private static void CheckOwned(string path, bool data)
    {
        var acl = Directory.GetAccessControl(path);
        if (!Trusted(acl.GetOwner(typeof(SecurityIdentifier)))) throw new InvalidOperationException("该目录由其他账户拥有，请选择一个新的专用目录：" + path);
        var unsafeRights = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles |
            FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true,true,typeof(SecurityIdentifier))) {
            if (rule.AccessControlType == AccessControlType.Allow && (rule.PropagationFlags & PropagationFlags.InheritOnly) == 0 &&
                !Trusted(rule.IdentityReference) && !(data && rule.IdentityReference.Equals(LocalService)) &&
                (rule.FileSystemRights & unsafeRights) != 0)
                throw new InvalidOperationException("所选目录的写入权限过宽，请指定一个新的专用目录：" + path);
        }
    }
    private static void SecureFolder(string path, FileSystemRights access, bool publicRead)
    {
        NoLinks(path);
        if (!Directory.Exists(path)) Directory.CreateDirectory(path, Permissions(access, publicRead));
        CheckOwned(path, access == FileSystemRights.Modify);
    }
    internal static void CheckDataAccess(string path)
    {
        CheckOwned(path,true);
        bool writable = Directory.GetAccessControl(path).GetAccessRules(true,true,typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>()
            .Any(r => r.IdentityReference.Equals(LocalService) && r.AccessControlType == AccessControlType.Allow &&
                (r.FileSystemRights & FileSystemRights.Modify) == FileSystemRights.Modify);
        if (!writable) throw new InvalidOperationException("该目录还没有专用工作台写入权限。");
    }
    private static bool ServiceData(string path)
    {
        try { CheckDataAccess(path); return true; }
        catch (InvalidOperationException) { return false; }
    }
    internal static string DataFolder(string path,string previousDataDir)
    {
        string volume = Path.GetPathRoot(path);
        if (String.IsNullOrEmpty(volume) || path.Length <= volume.Length || new DriveInfo(volume).DriveType != DriveType.Fixed ||
            Inside(path, Environment.GetFolderPath(Environment.SpecialFolder.Windows)) || Inside(path, Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)) ||
            Inside(path, Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86)) ||
            (Inside(path, HostConfig.SettingsRoot) && !Inside(path, Path.Combine(HostConfig.SettingsRoot, "data"))) ||
            Inside(HostConfig.SettingsRoot, path))
            throw new InvalidOperationException("请使用本机固定磁盘上的专用数据目录，例如 D:\\PumpSopData。");
        for (var dir = new DirectoryInfo(path); dir != null; dir=dir.Parent)
            if (dir.Name.StartsWith(".import-",StringComparison.OrdinalIgnoreCase) && dir.Parent!=null &&
                String.Equals(dir.Parent.Name,DataMigration.ContainerName,StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("所选位置是未完成的迁移副本，请重新选择完整的源数据目录。");
        using (var pins = new DirectoryPins()) {
            pins.Hold(path);
            if (!Directory.Exists(path) && String.Equals(previousDataDir,path,StringComparison.OrdinalIgnoreCase))
                throw new DirectoryNotFoundException("原数据目录不可用，请检查磁盘，或选择完整的工作台副本：" + path);
            if (Directory.Exists(path)) {
                bool ready=ServiceData(path), restore=DataMigration.HasDatabase(path,ready);
                if (!restore) {
                    if (String.Equals(path,previousDataDir,StringComparison.OrdinalIgnoreCase)) DataMigration.RequirePendingStart(path);
                    bool container=String.Equals(Path.GetFileName(path),DataMigration.ContainerName,StringComparison.OrdinalIgnoreCase);
                    string child=Path.Combine(path,container ? "data" : "PumpSopData");
                    if (Directory.Exists(child)) {
                        pins.Hold(child);
                        bool childReady=ServiceData(child);
                        if (DataMigration.HasDatabase(child,childReady)) { path=child; ready=childReady; restore=true; }
                    }
                    if (!restore && container && Directory.EnumerateFileSystemEntries(path).Any())
                        throw new InvalidOperationException("此处还没有完成迁移的数据库，请选择完整的源数据目录。");
                }
                if (restore) {
                    if (ready && (String.Equals(path,previousDataDir,StringComparison.OrdinalIgnoreCase) || DataMigration.ImportedHere(path)))
                        return path;
                    string container=Path.Combine(path,DataMigration.ContainerName); pins.Hold(container);
                    SecureFolder(container,FileSystemRights.ReadAndExecute,false); pins.Hold(container);
                    CheckOwned(container,false);
                    string root=Path.GetDirectoryName(typeof(Deployment).Assembly.Location);
                    return DataMigration.CopyToNewData(path,container,NodeHost.NodePath(root),
                        Path.Combine(root,"verify-data.mjs"),Permissions(FileSystemRights.Modify,false));
                }
                if (!ready) {
                    path=Path.Combine(path,"PumpSopData"); pins.Hold(path);
                    if (Directory.Exists(path) && Directory.EnumerateFileSystemEntries(path).Any())
                        throw new InvalidOperationException("已有目录包含其他文件：" + path + "。请选择新的专用目录。");
                }
            }
            SecureFolder(path,FileSystemRights.Modify,false);
            CheckDataAccess(path);
            DataMigration.MarkNew(path);
            return path;
        }
    }
    internal static string Quote(string value)
    {
        var result = new StringBuilder("\""); int slash = 0;
        foreach (char c in value) {
            if (c == '\\') { slash++; continue; }
            result.Append('\\', c == '"' ? slash * 2 + 1 : slash); result.Append(c); slash = 0;
        }
        result.Append('\\', slash * 2); return result.Append('"').ToString();
    }
    private static void Sc(params string[] arguments)
    {
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe"), String.Join(" ",arguments.Select(Quote))) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        using (var process = Process.Start(start)) {
            string result = process.StandardOutput.ReadToEnd(); process.WaitForExit();
            if (process.ExitCode != 0) throw new InvalidOperationException("Windows 服务配置失败（" + process.ExitCode + "）。" + result);
        }
    }
    private static bool Registered()
    {
        using (var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + HostConfig.ServiceName)) {
            if (key == null) return false;
            string target = "\"" + Path.Combine(InstallRoot, "SopHost.exe") + "\" --service";
            if (!String.Equals((string)key.GetValue("ImagePath"), target, StringComparison.OrdinalIgnoreCase) ||
                !String.Equals((string)key.GetValue("ObjectName"), @"NT AUTHORITY\LocalService", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("同名服务属于其他安装，请在 Windows 服务中核对其路径和账户。");
            return true;
        }
    }
    private static void Register()
    {
        if (!Registered()) Sc("create", HostConfig.ServiceName, "binPath=", "\"" + Application.ExecutablePath + "\" --service",
            "start=", "demand", "obj=", @"NT AUTHORITY\LocalService", "DisplayName=", "工序教学视频制作工作台 · 主机服务");
        Sc("failure", HostConfig.ServiceName, "reset=", "86400", "actions=", "restart/30000/restart/60000/restart/120000");
        Sc("failureflag",HostConfig.ServiceName,"1");
    }
    private static void Stop()
    {
        if (!Registered()) return;
        using (var service = new ServiceController(HostConfig.ServiceName)) {
            if (service.Status == ServiceControllerStatus.Stopped) return;
            if (service.Status != ServiceControllerStatus.StopPending) service.Stop();
            service.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
        }
    }
    private static void Firewall(HostConfig cfg)
    {
        dynamic policy = Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2", true));
        policy.Rules.Remove(RuleName);
        if (cfg == null) return;
        var adapter = Adapter.List().First(n => n.Address == cfg.Address);
        dynamic rule = Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FWRule", true));
        rule.Name = RuleName; rule.Description = "工序教学视频制作工作台，仅所选网卡的域或专用网络及本地子网。";
        rule.Protocol = 6; rule.Direction = 1; rule.Action = 1;
        string label;
        rule.Profiles = !String.IsNullOrEmpty(cfg.AllowedPublicNetwork) && cfg.AllowedPublicNetwork == adapter.PublicNetwork(out label) ? 7 : 3;
        rule.ApplicationName = NodeHost.NodePath(InstallRoot); rule.LocalAddresses = cfg.Address;
        rule.LocalPorts = cfg.Port.ToString(); rule.RemoteAddresses = "LocalSubnet";
        rule.Interfaces = new object[] { adapter.Name }; rule.EdgeTraversal = false; rule.Enabled = true;
        policy.Rules.Add(rule);
    }
    private static void WriteConfig(HostConfig cfg)
    {
        string temp = Path.Combine(HostConfig.SettingsRoot, Guid.NewGuid().ToString("N") + ".tmp");
        try {
            cfg.Xml().Save(temp);
            if (File.Exists(HostConfig.SettingsPath)) File.Replace(temp,HostConfig.SettingsPath,null);
            else File.Move(temp,HostConfig.SettingsPath);
        } finally { if (File.Exists(temp)) File.Delete(temp); }
    }
    private static void Start(HostConfig cfg)
    {
        using (var service = new ServiceController(HostConfig.ServiceName)) {
            service.Start(); service.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(35));
        }
        Firewall(cfg);
        Sc("config",HostConfig.ServiceName,"start=",cfg.AutoStart ? "delayed-auto" : "demand");
    }
    private static void SelectCertificate(HostConfig cfg, string password)
    {
        if (String.IsNullOrEmpty(cfg.Pfx)) return;
        byte[] pfx = File.ReadAllBytes(cfg.Pfx);
        using (var certificate = new X509Certificate2(pfx, password, (X509KeyStorageFlags)32)) {
            if (!certificate.HasPrivateKey || certificate.NotAfter < DateTime.Now || certificate.NotBefore > DateTime.Now)
                throw new InvalidOperationException("PFX 必须包含私钥并在有效期内。");
        }
        cfg.TlsId = Guid.NewGuid().ToString("N");
        SecureFolder(Path.Combine(HostConfig.SettingsRoot, "private"), FileSystemRights.ReadAndExecute, false);
        File.WriteAllBytes(cfg.PrivateFile(".pfx"), pfx);
        File.WriteAllText(cfg.PrivateFile(".key"), HostConfig.Protect(password));
        cfg.Pfx = null;
    }
    private static void Online(string request)
    {
        var input = HostConfig.ReadXml(request);
        var cfg = HostConfig.FromXml(input);
        cfg.Validate(false);
        var old = File.Exists(HostConfig.SettingsPath) ? HostConfig.Read(HostConfig.SettingsPath) : null;
        cfg.DataDir = DataFolder(cfg.DataDir,old==null ? null : old.DataDir);
        if (!String.IsNullOrEmpty(cfg.TlsId) && (old == null || cfg.TlsId != old.TlsId)) throw new InvalidOperationException("证书配置已变更，请刷新后重试。");
        string secret = (string)input.Element("Secret");
        bool wasOnline = old != null && Status() == "已上线";
        SelectCertificate(cfg, String.IsNullOrEmpty(secret) ? "" : HostConfig.Unprotect(secret));
        Register();
        try {
            Stop(); Sc("config",HostConfig.ServiceName,"start=","demand");
            Firewall(null); WriteConfig(cfg); Start(cfg);
        } catch (Exception ex) {
            string rollback = "";
            try {
                try { Stop(); } finally { Firewall(null); }
            } catch (Exception cleanup) { rollback = "\n清理新服务时出现问题：" + cleanup.Message; }
            if (old != null) {
                // Always restore the saved values, even if the old network is currently unreachable.
                WriteConfig(old);
                try { if (wasOnline) Start(old); rollback += "\n已恢复上次的配置。"; }
                catch (Exception failed) { rollback += "\n已恢复旧配置，旧服务未能上线：" + failed.Message; }
            }
            throw new InvalidOperationException("上线失败。请检查端口、证书和网络，并查看 " + Path.Combine(cfg.DataDir, "host.log") + "\n" + ex.Message + rollback, ex);
        }
        if (old != null && !String.IsNullOrEmpty(old.TlsId) && old.TlsId != cfg.TlsId) {
            File.Delete(old.PrivateFile(".pfx")); File.Delete(old.PrivateFile(".key"));
        }
    }
    internal static void Manage(string command, string request)
    {
        CheckInstall();
        if (!Elevated) throw new UnauthorizedAccessException("请以 Windows 管理员身份执行此操作。");
        // A protected file serializes service, firewall and configuration changes across desktops.
        SecureFolder(HostConfig.SettingsRoot, FileSystemRights.ReadAndExecute, true);
        using (File.Open(Path.Combine(HostConfig.SettingsRoot, "manage.lock"),FileMode.OpenOrCreate,FileAccess.Write,FileShare.None)) {
            if (command == "--online") Online(request);
            else if (command == "--install-service") Register();
            else {
                bool exists = Registered();
                if (exists) {
                    Sc("config",HostConfig.ServiceName,"start=","demand"); Stop();
                    if (command == "--remove-service") Sc("delete",HostConfig.ServiceName);
                }
                Firewall(null);
            }
        }
    }
    internal static string Status()
    {
        if (!Registered()) return "尚未部署";
        using (var service = new ServiceController(HostConfig.ServiceName)) {
            switch (service.Status) {
                case ServiceControllerStatus.Running: return "已上线";
                case ServiceControllerStatus.Stopped: return "已下线";
                case ServiceControllerStatus.StartPending: return "正在启动";
                case ServiceControllerStatus.StopPending: return "正在停止";
                default: return "服务正在切换状态";
            }
        }
    }
}

internal sealed class ControllerWindow : Form
{
    private readonly ComboBox adapter = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList };
    private readonly NumericUpDown port = new NumericUpDown { Minimum = 1, Maximum = 65535 };
    private readonly TextBox data = new TextBox(), pfx = new TextBox { ReadOnly = true };
    private readonly TextBox password = new TextBox { UseSystemPasswordChar = true };
    private readonly CheckBox tls = new CheckBox { Text = "使用 HTTPS", AutoSize = true };
    private readonly CheckBox auto = new CheckBox { Text = "Windows 启动后自动上线", AutoSize = true };
    private readonly TextBox url = new TextBox { ReadOnly = true };
    private readonly Label status = new Label(), hint = new Label();
    private readonly Button online = new Button(), offline = new Button(), local = new Button(), copy = new Button();
    private readonly Button choose = new Button(), generate = new Button();
    private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 5000 };
    private readonly TableLayoutPanel grid = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22), ColumnCount = 3, AutoScroll = true };
    private HostConfig saved;
    private string selectedPfx;
    private bool busy;

    internal ControllerWindow()
    {
        Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        Text = "工序教学视频制作工作台 · 局域网部署中心";
        Font = new Font("Microsoft YaHei UI", 9.5f);
        StartPosition = FormStartPosition.CenterScreen; AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(735, 585); MinimumSize = new Size(695, 615);
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 116));
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 222));
        Controls.Add(grid);
        status.Font = new Font(Font.FontFamily, 16, FontStyle.Bold);
        Full(status, 45);
        var listAdapters = new Button();
        ButtonText(listAdapters, "刷新网卡", delegate { Adapters(ChosenAddress()); });
        Row("监听网卡 / IPv4", adapter, listAdapters);
        Row("服务端口", port, null);
        var browse = new Button();
        ButtonText(browse, "选择数据目录…", delegate {
            using (var dlg = new FolderBrowserDialog { Description = "选择新的专用目录或以前的工作台数据目录", SelectedPath = data.Text })
                if (dlg.ShowDialog(this) == DialogResult.OK) data.Text = dlg.SelectedPath;
        });
        Row("数据目录", data, browse);
        Row("开机自启", auto, null); Row("连接方式", tls, null);
        ButtonText(choose, "选择 PFX…", delegate {
            using (var dlg = new OpenFileDialog { Filter = "含私钥的证书 (*.pfx;*.p12)|*.pfx;*.p12" }) {
                if (dlg.ShowDialog(this) == DialogResult.OK) SetPfx(dlg.FileName, "");
            }
        });
        ButtonText(generate, "生成内网证书…", delegate {
            string path, secret;
            if (LanCertificate.Create(this, ChosenAddress(), out path, out secret)) SetPfx(path, secret);
        });
        Row("服务器证书", pfx, Buttons(choose, generate));
        Row("新证书密码", password, null);
        hint.ForeColor = SystemColors.GrayText;
        Full(hint, 52);
        ButtonText(online, "一键上线", async delegate { await Apply(true); });
        ButtonText(offline, "一键下线", async delegate { await Apply(false); });
        Full(Buttons(online, offline), 44);
        Row("同事访问地址", url, copy);
        ButtonText(copy, "复制网址", delegate { Clipboard.SetText(url.Text); });
        ButtonText(local, "打开本机管理员入口", delegate { Process.Start(saved.LocalUrl + "/login"); });
        Row("本机管理", local, null);
        tls.CheckedChanged += delegate { TlsControls(); };
        Shown += delegate { LoadSaved(); RefreshStatus(); timer.Start(); };
        timer.Tick += delegate { if (!busy) RefreshStatus(); };
        FormClosing += (s,e) => { if (busy) e.Cancel = true; };
        FormClosed += delegate { timer.Dispose(); LanCertificate.Discard(selectedPfx); };
    }
    private static void ButtonText(Button button, string caption, EventHandler click)
    {
        button.Text = caption; button.AutoSize = true; button.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        button.Padding = new Padding(4,1,4,1); button.Click += click;
    }
    private static FlowLayoutPanel Buttons(params Button[] buttons)
    {
        var panel = new FlowLayoutPanel { WrapContents = false, Margin = Padding.Empty, Dock = DockStyle.Fill };
        foreach (var button in buttons) panel.Controls.Add(button);
        return panel;
    }
    private void Full(Control control, int height)
    {
        var row = grid.RowCount++; grid.RowStyles.Add(new RowStyle(SizeType.Absolute,height));
        grid.Controls.Add(control,0,row); grid.SetColumnSpan(control,3); control.Dock = DockStyle.Fill;
    }
    private void Row(string caption, Control input, Control action)
    {
        var row = grid.RowCount++; grid.RowStyles.Add(new RowStyle(SizeType.Absolute,39));
        grid.Controls.Add(new Label { Text = caption, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft },0,row);
        grid.Controls.Add(input,1,row); input.Anchor = AnchorStyles.Left | AnchorStyles.Right;
        if (action != null) { grid.Controls.Add(action,2,row); action.Anchor = AnchorStyles.Left | AnchorStyles.Right; }
        else grid.SetColumnSpan(input,2);
    }
    private string ChosenAddress() { var selected = adapter.SelectedItem as Adapter; return selected == null ? "" : selected.Address; }
    private void Adapters(string selected)
    {
        adapter.Items.Clear();
        var choices = Adapter.List();
        foreach (var a in choices) {
            string label;
            try { a.PublicNetwork(out label); a.Label = label; } catch { }
        }
        adapter.Items.AddRange(choices);
        var items = adapter.Items.Cast<Adapter>().ToList(); int match = items.FindIndex(a => a.Address == selected);
        if (items.Count != 0) adapter.SelectedIndex = match < 0 ? 0 : match;
    }
    private void LoadSaved()
    {
        saved = File.Exists(HostConfig.SettingsPath) ? HostConfig.Read(HostConfig.SettingsPath) : HostConfig.Defaults();
        Adapters(saved.Address); port.Value = saved.Port; data.Text = saved.DataDir;
        auto.Checked = saved.AutoStart; tls.Checked = saved.Https;
        selectedPfx = null; password.Clear(); pfx.Text = saved.Https ? "沿用已保存的证书" : "";
        TlsControls();
    }
    private void SetPfx(string path, string secret)
    {
        if (selectedPfx != path) LanCertificate.Discard(selectedPfx);
        selectedPfx = path; pfx.Text = path; password.Text = secret; tls.Checked = true; TlsControls();
    }
    private void TlsControls()
    {
        pfx.Enabled = choose.Enabled = tls.Checked; password.Enabled = tls.Checked && !String.IsNullOrEmpty(selectedPfx);
        hint.Text = tls.Checked ? "同事使用 HTTPS 地址。若使用自签证书，须先核对指纹并在各终端信任公开证书。"
            : "HTTP 会以明文传输账号和密码。若需在同事的浏览器录音，请生成内网证书或勾选 HTTPS 并选择已有证书。";
    }
    private void RefreshStatus()
    {
        try {
            string current = Deployment.Status();
            bool? setup = current == "已上线" ? saved.Bootstrap() : null;
            local.Enabled = copy.Enabled = setup.HasValue; url.Text = setup.HasValue ? saved.PublicUrl + "/" : "";
            offline.Enabled = current != "尚未部署" && current != "已下线";
            status.Text = current + (current == "已上线" ?
                (setup.HasValue ? (setup.Value ? "  ·  等待本机设置首位管理员" : "  ·  管理员已设置") : "  ·  服务未响应") : "");
        } catch (Exception ex) {
            status.Text = "无法读取服务状态"; hint.Text = ex.Message;
            local.Enabled = copy.Enabled = false; url.Clear();
        }
    }
    private async Task Apply(bool start)
    {
        string request = null;
        try {
            Deployment.CheckInstall();
            if (start) {
                var cfg = new HostConfig { Address = ChosenAddress(), Port = (int)port.Value, DataDir = data.Text.Trim(), AutoStart = auto.Checked,
                    TlsId = tls.Checked && String.IsNullOrEmpty(selectedPfx) ? saved.TlsId : null, Pfx = tls.Checked ? selectedPfx : null };
                cfg.Validate(false);
                if (tls.Checked && !cfg.Https) throw new InvalidOperationException("请先选择含私钥的 PFX 证书，或点击「生成内网证书」。");
                string publicName;
                string publicID = ((Adapter)adapter.SelectedItem).PublicNetwork(out publicName);
                if (!String.IsNullOrEmpty(publicID)) {
                    var answer = MessageBox.Show(this, "Windows 将「" + publicName + "」标为公用网络。\n\n你确认此网络是公司内网，并允许同事通过所选接口的本地子网连接 " + cfg.Address + ":" + cfg.Port + " 吗？",
                        "确认允许此内网访问", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                    if (answer != DialogResult.Yes) return;
                    cfg.AllowedPublicNetwork = publicID;
                }
                var x = cfg.Xml();
                if (!String.IsNullOrEmpty(cfg.Pfx)) x.Add(new XElement("Secret",HostConfig.Protect(password.Text)));
                request = Path.Combine(Path.GetTempPath(), "PumpSop-request-" + Guid.NewGuid().ToString("N") + ".xml");
                var permissions = new FileSecurity();
                permissions.SetAccessRuleProtection(true,false);
                permissions.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User,FileSystemRights.FullControl,AccessControlType.Allow));
                permissions.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid,null),FileSystemRights.Read,AccessControlType.Allow));
                using (var file = new FileStream(request,FileMode.CreateNew,FileSystemRights.FullControl,FileShare.None,4096,FileOptions.None,permissions)) x.Save(file);
            }
            busy = true; grid.Enabled = false; UseWaitCursor = true; status.Text = start ? "正在上线…" : "正在下线…";
            var info = new ProcessStartInfo(Application.ExecutablePath,start ? "--online " + Deployment.Quote(request) : "--offline") {
                UseShellExecute = true, Verb = "runas", WorkingDirectory = Deployment.InstallRoot };
            using (var helper = Process.Start(info)) {
                await Task.Run(() => helper.WaitForExit());
                if (helper.ExitCode == 0) { LanCertificate.Discard(selectedPfx); LoadSaved(); }
            }
        } catch (Win32Exception ex) {
            if (ex.NativeErrorCode != 1223) Error(ex);
        } catch (Exception ex) { Error(ex); }
        finally {
            if (request != null && File.Exists(request)) File.Delete(request);
            busy = false; grid.Enabled = true; UseWaitCursor = false; RefreshStatus();
        }
    }
    internal static void Error(Exception ex)
    {
        MessageBox.Show("操作未完成。\n" + ex.Message,"工序教学视频制作工作台 · 局域网部署中心",MessageBoxButtons.OK,MessageBoxIcon.Error);
    }
}

internal static class ControllerProgram
{
    [STAThread] private static int Main(string[] args)
    {
        try {
            if (args.Length == 0) {
                Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += (s,e) => ControllerWindow.Error(e.Exception);
                Application.Run(new ControllerWindow());
            } else if (args.Length == 1 && args[0] == "--service") {
                Deployment.CheckInstall(); ServiceBase.Run(new HostService());
            } else if ((args.Length == 2 || args.Length == 3) && args[0] == "--foreground") {
                var cfg = HostConfig.Read(args[1]);
                using (var host = new NodeHost(cfg,args.Length == 3 ? args[2] : AppDomain.CurrentDomain.BaseDirectory)) {
                    try { host.Start(true); host.Child.WaitForExit(); return host.Child.ExitCode; }
                    catch (Exception ex) { host.Log("前台运行失败：" + ex.Message); throw; }
                }
            } else if ((args.Length == 2 && (args[0] == "--online" || args[0] == "--online-quiet")) || (args.Length == 1 &&
                (args[0] == "--offline" || args[0] == "--offline-quiet" || args[0] == "--install-service" || args[0] == "--stop-service" || args[0] == "--remove-service"))) {
                Deployment.Manage(args[0].Replace("-quiet",""),args.Length == 2 ? args[1] : null);
            } else throw new ArgumentException("部署中心参数无效。");
            return 0;
        } catch (Exception ex) {
            if (args.Length == 0 || args[0] == "--online" || args[0] == "--offline") ControllerWindow.Error(ex);
            else using (var output = new StreamWriter(Console.OpenStandardError(),new UTF8Encoding(false))) output.WriteLine(ex.Message);
            return 1;
        }
    }
}
