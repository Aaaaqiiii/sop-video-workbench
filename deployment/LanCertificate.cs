using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Windows.Forms;

internal static class LanCertificate
{
    private static readonly string Pending = Path.Combine(Environment.GetFolderPath(
        Environment.SpecialFolder.LocalApplicationData), "PumpSopLan", "pending-certificates");

    public static bool Create(IWin32Window owner, string selectedIp, out string pfxPath, out string password)
    {
        pfxPath = password = "";
        using (var dialog = new SaveFileDialog {
            Title = "保存发给同事的公开证书", FileName = "工序教学视频制作工作台-" + selectedIp + ".cer",
            Filter = "公开证书 (*.cer)|*.cer", DefaultExt = "cer"
        }) {
            if (dialog.ShowDialog(owner) != DialogResult.OK) return false;
            try {
                string digest = Generate(selectedIp, dialog.FileName, out pfxPath, out password);
                MessageBox.Show(owner, "已生成这台主机专用的 HTTPS 证书。保存设置并重新上线后生效。\n\n" +
                    "只把选定的 .cer 文件和下方指纹通过公司已有的可信渠道发给同事。在需要网页内录音的 Windows 电脑上，核对 SHA-256 后双击 .cer，选择「安装证书 → 当前用户 → 受信任的根证书颁发机构」，再用部署中心显示的 HTTPS 地址访问。\n\n" +
                    "公开证书 SHA-256\n" + digest + "\n\n指纹同时保存在 .cer.sha256.txt 中。IP 变更后需重新生成和分发证书。", "内网 HTTPS");
                return true;
            } catch (Exception ex) {
                Discard(pfxPath); pfxPath = password = "";
                MessageBox.Show(owner, ex.Message, "生成证书失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
        }
    }

    internal static string Generate(string address, string publicFile, out string pfxPath, out string password)
    {
        pfxPath = password = "";
        IPAddress ip;
        if (!IPAddress.TryParse(address, out ip) || ip.AddressFamily != AddressFamily.InterNetwork ||
            ip.Equals(IPAddress.Any) || IPAddress.IsLoopback(ip))
            throw new ArgumentException("请先选择同事可以访问的 IPv4 地址。");
        Directory.CreateDirectory(Pending);
        string generated = Path.Combine(Pending, Guid.NewGuid().ToString("N") + ".pfx");
        try {
            using (var rootKey = new RSACng(3072))
            using (var siteKey = new RSACng(2048))
            using (var rng = RandomNumberGenerator.Create()) {
                var auth = new OidCollection { new Oid("1.3.6.1.5.5.7.3.1") };
                var rootReq = new CertificateRequest("CN=Pump SOP " + Guid.NewGuid().ToString("N"), rootKey,
                    HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                rootReq.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, true, 0, true));
                rootReq.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
                rootReq.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(auth, false));
                DateTimeOffset now = DateTimeOffset.UtcNow;
                using (var root = rootReq.CreateSelfSigned(now.AddDays(-1), now.AddYears(5))) {
                    var leaf = new CertificateRequest("CN=" + ip.ToString(), siteKey, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                    var san = new SubjectAlternativeNameBuilder();
                    san.AddIpAddress(ip);
                    san.AddIpAddress(IPAddress.Loopback);
                    san.AddDnsName("localhost");
                    leaf.CertificateExtensions.Add(san.Build());
                    leaf.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
                    leaf.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.KeyEncipherment, true));
                    leaf.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(auth, false));
                    byte[] serial = new byte[16], secret = new byte[32]; rng.GetBytes(serial); rng.GetBytes(secret);
                    // The issuer key exists only while signing this host certificate.
                    using (var signed = leaf.Create(root, now.AddHours(-12), now.AddYears(2), serial))
                    using (var server = signed.CopyWithPrivateKey(siteKey))
                    using (var sha = SHA256.Create()) {
                        password = Convert.ToBase64String(secret);
                        File.WriteAllBytes(generated, server.Export(X509ContentType.Pfx, password));
                        byte[] publicBytes = root.Export(X509ContentType.Cert);
                        string digest = BitConverter.ToString(sha.ComputeHash(publicBytes)).Replace("-", "");
                        File.WriteAllBytes(publicFile, publicBytes);
                        File.WriteAllText(publicFile + ".sha256.txt", digest + "  " + Path.GetFileName(publicFile) + Environment.NewLine);
                        pfxPath = generated;
                        return digest;
                    }
                }
            }
        } catch { Discard(generated); throw; }
    }

    public static void Discard(string path)
    {
        if (String.IsNullOrEmpty(path)) return;
        try {
            string full = Path.GetFullPath(path);
            Guid id;
            if (String.Equals(Path.GetDirectoryName(full), Pending, StringComparison.OrdinalIgnoreCase) &&
                Path.GetExtension(full).Equals(".pfx", StringComparison.OrdinalIgnoreCase) &&
                Guid.TryParseExact(Path.GetFileNameWithoutExtension(full), "N", out id)) File.Delete(full);
        } catch (IOException) { } catch (UnauthorizedAccessException) { }
    }
}
