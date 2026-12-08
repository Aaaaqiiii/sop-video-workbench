using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("工序教学视频制作工作台 · 安装程序")]
[assembly: AssemblyProduct("工序教学视频制作工作台")]
[assembly: AssemblyVersion("1.1.1.0")]

internal static class Setup
{
    static readonly string Cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PumpSopSetup");
    static readonly string Installer = Path.Combine(Environment.SystemDirectory, "msiexec.exe");
    static readonly string Host = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PumpSopWorkbench", "SopHost.exe");
    static string LastLog;

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            CheckPlatform();
            if (args.Length == 2 && args[0] == "--layout") return Run(args[1]);
            if (args.Length == 1 && args[0] == "--install") return Run(null);
            if (args.Length != 0) return 87;
            Application.Run(new SetupWindow());
            return Environment.ExitCode;
        } catch (Exception e) {
            if (args.Length == 0) MessageBox.Show(e.Message, "安装程序", MessageBoxButtons.OK, MessageBoxIcon.Error);
            else Console.Error.WriteLine(e.Message);
            return 1;
        }
    }

    static void CheckPlatform()
    {
        if (!Environment.Is64BitOperatingSystem || !Environment.Is64BitProcess)
            throw new InvalidOperationException("请在 64 位（x64）Windows 上运行安装包。");
        using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full")) {
            if (key == null || Convert.ToInt32(key.GetValue("Release", 0)) < 528040)
                throw new InvalidOperationException("安装程序需要 Microsoft .NET Framework 4.8 或更高版本。请先完成该 Windows 组件的安装。");
        }
    }

    static string Quote(string path) { return "\"" + path + "\""; }
    static string Checksum(Stream stream) {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
    }

    static int Run(string layout)
    {
        string folder = Path.Combine(Cache, PayloadInfo.Hash);
        Directory.CreateDirectory(folder);
        string package = Path.Combine(folder, "PumpSopWorkbench.msi");
        bool valid = false;
        if (File.Exists(package))
            using (var existing = File.OpenRead(package)) valid = String.Equals(Checksum(existing), PayloadInfo.Hash, StringComparison.OrdinalIgnoreCase);
        if (!valid) {
            string candidate = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".partial");
            try {
                using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("PumpSopWorkbench.msi"))
                using (var stream = new FileStream(candidate, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None)) {
                    resource.CopyTo(stream); stream.Position = 0;
                    if (Checksum(stream) != PayloadInfo.Hash) throw new InvalidDataException("安装包数据校验失败。请重新复制完整 EXE。");
                }
                if (File.Exists(package)) File.Replace(candidate, package, null);
                else File.Move(candidate, package);
            } finally { if (File.Exists(candidate)) File.Delete(candidate); }
        }
        LastLog = Path.Combine(folder, "install-" + DateTime.Now.ToString("yyyyMMdd-HHmmss-fff") + ".log");
        string command;
        if (layout == null) command = "/i " + Quote(package) + " /passive";
        else {
            string destination = Path.GetFullPath(layout);
            Directory.CreateDirectory(destination);
            if (Directory.GetFileSystemEntries(destination).Length != 0) throw new IOException("安装映像验收目录必须为空。");
            command = "/a " + Quote(package) + " /qn TARGETDIR=" + Quote(destination);
        }
        using (var held = new FileStream(package, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            if (Checksum(held) != PayloadInfo.Hash) throw new InvalidDataException("安装包数据校验失败。");
            var info = new ProcessStartInfo(Installer, command + " /norestart /L*v " + Quote(LastLog)) {
                UseShellExecute = true, WorkingDirectory = Environment.SystemDirectory
            };
            if (layout == null) info.Verb = "runas";
            using (var process = Process.Start(info)) { process.WaitForExit(); return process.ExitCode; }
        }
    }

    sealed class SetupWindow : Form
    {
        readonly Label status = new Label();
        readonly Button install = new Button();
        readonly Button log = new Button();
        bool ready, working;
        public SetupWindow()
        {
            Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            Text = "工序教学视频制作工作台 · 主机安装"; StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi; ClientSize = new Size(510, 235);
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false;
            Font = new Font("Microsoft YaHei UI", 10); BackColor = Color.White;
            var title = new Label { Text = "安装工序教学视频制作工作台", Font = new Font(Font.FontFamily, 17, FontStyle.Bold), AutoSize = true, Left = 24, Top = 21 };
            status.SetBounds(26, 68, 456, 83); status.Text = "在存放视频的 Windows 主机上安装。安装完成后，打开部署中心选择网络、端口和视频存储位置，再点「一键上线」。";
            install.SetBounds(314, 160, 164, 42); install.Text = "一键安装";
            install.Click += async delegate { await Install(); };
            log.Text = "查看安装日志"; log.SetBounds(26, 163, 134, 36); log.Visible = false;
            log.Click += delegate { if (File.Exists(LastLog)) Process.Start(new ProcessStartInfo("notepad.exe", Quote(LastLog)) { UseShellExecute = true }); };
            Controls.AddRange(new Control[] { title, status, install, log }); AcceptButton = install;
            FormClosing += delegate(object s, FormClosingEventArgs e) { if (working) e.Cancel = true; };
        }
        async Task Install()
        {
            if (ready) { Process.Start(new ProcessStartInfo(Host) { UseShellExecute = true }); Close(); return; }
            working = true; install.Enabled = false; status.Text = "正在校验并安装程序。Windows 提示时，请确认管理员授权。";
            try {
                int code = await Task.Run(() => Run(null)); Environment.ExitCode = code;
                if ((code == 0 || code == 3010) && File.Exists(Host)) {
                    status.Text = code == 3010 ? "安装完成。Windows 要求重启后再上线。" : "安装完成。请打开部署中心，开始设置这台主机。";
                    install.Text = "打开部署中心"; ready = true;
                } else {
                    status.Text = "安装未完成（Windows Installer " + code + "）。" +
                        (code == 1618 ? "另一个安装程序正在运行，请稍后重试。" : code == 112 ? "系统盘空间不足。" : "请查看安装日志了解原因。");
                    install.Text = "重试安装";
                }
            } catch (Win32Exception ex) { status.Text = ex.NativeErrorCode == 1223 ? "已取消 Windows 管理员授权。点击下方按钮可以重新安装。" : ex.Message; }
            catch (Exception ex) { status.Text = ex.Message; }
            finally { install.Enabled = true; working = false; log.Visible = File.Exists(LastLog); }
        }
    }
}
