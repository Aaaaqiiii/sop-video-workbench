// Opt-in, elevated acceptance run on an otherwise uninstalled Windows machine.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Xml.Linq;
using Microsoft.Win32;

internal static class TestMachine
{
    const string ServiceName = "PumpSopLanHost", Product = "工序教学视频制作工作台", Rule = "PumpSopLanHost - local subnet";
    static readonly string Program = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PumpSopWorkbench");
    static readonly string Settings = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PumpSopLan");
    static readonly string Host = Path.Combine(Program, "SopHost.exe");
    static readonly string Nonce = Guid.NewGuid().ToString("N");
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string output, temp, local, lan, data;
    static void Log(string line) { File.AppendAllText(output, DateTime.Now.ToString("HH:mm:ss") + " " + line + Environment.NewLine, Encoding.UTF8); }
    static void Check(bool ok, string message) { if (!ok) throw new InvalidOperationException(message); }
    static string Arg(string path) { return "\"" + path + "\""; }
    static string RegProduct() {
        using (var uninstall = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall")) {
            foreach (var id in uninstall.GetSubKeyNames()) using (var key = uninstall.OpenSubKey(id)) {
                Guid guid;
                if ((string)key.GetValue("DisplayName") == Product && Guid.TryParse(id, out guid)) return id;
            }
            return null;
        }
    }
    static bool ServiceExists() {
        using (var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+ServiceName)) return key != null;
    }
    static dynamic Firewall() { return Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2", true)); }
    static bool HasRule() {
        foreach (dynamic rule in Firewall().Rules) if (String.Equals((string)rule.Name, Rule, StringComparison.Ordinal)) return true;
        return false;
    }
    static void Run(string exe, string args, int timeout) {
        var start = new ProcessStartInfo(exe,args) {UseShellExecute=false,CreateNoWindow=true,RedirectStandardError=true};
        using (var child = Process.Start(start)) {
            var err = child.StandardError.ReadToEndAsync();
            Check(child.WaitForExit(timeout), "Timed out: "+Path.GetFileName(exe));
            Check(child.ExitCode==0 || child.ExitCode==3010, Path.GetFileName(exe)+" returned "+child.ExitCode+" "+err.Result);
        }
    }
    static Dictionary<string,object> Api(string url,string route,CookieContainer cookies,string method="GET",object body=null,int expected=200) {
        var req = (HttpWebRequest)WebRequest.Create(url+route);
        req.Proxy=null; req.AllowAutoRedirect=false; req.CookieContainer=cookies; req.Method=method; req.Timeout=15000;
        req.Headers["Origin"]=url; req.KeepAlive=false;
        if (body!=null) {
            var bytes=body as byte[];
            req.ContentType=bytes==null?"application/json":"application/octet-stream";
            if (bytes==null) bytes=Encoding.UTF8.GetBytes(Json.Serialize(body));
            req.ContentLength=bytes.Length; using (var stream=req.GetRequestStream()) stream.Write(bytes,0,bytes.Length);
        }
        HttpWebResponse res;
        try { res=(HttpWebResponse)req.GetResponse(); }
        catch(WebException e) { res=e.Response as HttpWebResponse; if(res==null)throw; }
        using(res) {
            Check((int)res.StatusCode==expected,method+" "+route+" returned "+(int)res.StatusCode+" expected "+expected);
            if(!res.ContentType.StartsWith("application/json")) return null;
            using(var reader=new StreamReader(res.GetResponseStream())) return Json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd());
        }
    }
    static void WaitJob(CookieContainer teacher, object queued) {
        var job=(Dictionary<string,object>)queued;
        for(int i=0;i<150;i++) {
            var current=Api(lan,"/api/jobs/"+job["id"],teacher);
            if((string)current["status"]=="succeeded")return;
            Check((string)current["status"]!="failed","Media job failed: "+Json.Serialize(current["error"])); Thread.Sleep(200);
        }
        throw new System.TimeoutException("Media job unfinished");
    }
    static void Exercise() {
        var admin=new CookieContainer(); var teacher=new CookieContainer(); var viewer=new CookieContainer();
        var user="qa"+Nonce.Substring(0,8); string pw=Guid.NewGuid().ToString("N");
        Check((bool)Api(local,"/api/auth/status",admin)["setupRequired"],"First-run bootstrap not available");
        Api(lan,"/api/accounts/bootstrap",viewer,"POST",new {username=user,password=pw,displayName="QA"},403);
        Api(local,"/api/accounts/bootstrap",admin,"POST",new {username=user,password=pw,displayName="QA"},201);
        foreach(string role in new[]{"teacher","viewer"})
            Api(local,"/api/accounts",admin,"POST",new {username=user+role,password=pw,displayName=role,role=role},201);
        Api(lan,"/api/session",teacher,"POST",new {username=user+"teacher",password=pw});
        Api(lan,"/api/session",viewer,"POST",new {username=user+"viewer",password=pw});
        var proj=Api(lan,"/api/projects",teacher,"POST",new{name="验收用视频",model="TEST"},201);
        string project="/api/projects/"+proj["id"];
        Api(lan,project,viewer,"GET",null,403);
        Api(lan,"/api/projects",viewer,"POST",new{name="denied"},403);
        string mp4=Path.Combine(temp,"upload.mp4");
        Run(Path.Combine(Program,@"work\lib_nodes\decoder\imageio_ffmpeg\binaries\ffmpeg-win-x86_64-v9.0.2.exe"),
            "-nostdin -hide_banner -loglevel error -f lavfi -i testsrc2=s=160x120:r=25 -t 0.4 -pix_fmt yuv420p "+Arg(mp4),15000);
        byte[] video=File.ReadAllBytes(mp4);
        var upload=Api(lan,project+"/uploads",teacher,"POST",new {kind="video",filename="source.mp4",byteLength=video.Length},201);
        string endpoint=(string)upload["uploadUrl"]; Api(lan,endpoint,teacher,"PUT",video);
        var asset=Api(lan,endpoint+"/complete",teacher,"POST",new {});
        Api(lan,(string)asset["url"],viewer,"GET",null,403);
        var note=Api(lan,project+"/annotations",teacher,"POST",new {kind="point",sourceMs=0,holdMs=0,text="验收前"},201);
        Api(lan,"/api/annotations/"+note["id"],teacher,"PATCH",new {rev=note["rev"],text="验收后"});
        var preview=Api(lan,project+"/drafts",teacher,"POST",new {},202);
        WaitJob(teacher,preview["job"]);
        string draft="/api/drafts/"+((Dictionary<string,object>)preview["draft"])["id"];
        var export=Api(lan,draft+"/exports",teacher,"POST",new {},202); WaitJob(teacher,export["job"]);
        Api(lan,"/api/exports/"+((Dictionary<string,object>)export["export"])["id"]+"/publish",teacher,"POST",new {});
        var library=Api(lan,"/api/projects",viewer);
        Check(((System.Collections.ICollection)library["projects"]).Count==1,"Viewer library should contain one published video");
        Api(lan,project,viewer,"DELETE",null,403);
        Api(lan,project,teacher,"DELETE");
        Log("PASS LocalService: LAN teacher login/upload/edit/render/publish/delete, viewer read-only and source denied");
    }
    static void NoLinks(string path) {
        foreach (var entry in new DirectoryInfo(path).GetFileSystemInfos()) {
            Check((entry.Attributes & FileAttributes.ReparsePoint)==0,"Unexpected link in test data: "+entry.FullName);
            var dir=entry as DirectoryInfo; if(dir!=null)NoLinks(dir.FullName);
        }
    }
    static int Main(string[] args) {
        if(args.Length!=6)return 87;
        string setup=Path.GetFullPath(args[0]), digest=args[1].ToUpperInvariant(), address=args[2], network=args[3];
        output=Path.GetFullPath(args[4]); temp=Path.GetDirectoryName(output);
        int port=Int32.Parse(args[5]);
        bool owns=false,passed=false;
        try {
            bool emptyProgram = !Directory.Exists(Program) || ((File.GetAttributes(Program)&FileAttributes.ReparsePoint)==0 && !Directory.EnumerateFileSystemEntries(Program).Any());
            Check(emptyProgram&&!Directory.Exists(Settings)&&!ServiceExists()&&!HasRule()&&RegProduct()==null,"Existing deployment; cancelled before install");
            Check(port!=4318&&port!=4319,"Protected developer port");
            local="http://127.0.0.1:"+port;lan="http://"+IPAddress.Parse(address)+":"+port;
            data=Path.Combine(Settings,"data");
            using(var sha=SHA256.Create()) using(var stream=new FileStream(setup,FileMode.Open,FileAccess.Read,FileShare.Read)) {
                Check(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","")==digest,"EXE hash changed");
                owns=true; Log("Installing released EXE via Windows Installer");
                Run(setup,"--install",180000);
            }
            Check(File.Exists(Host)&&RegProduct()!=null,"Missing MSI registration/install directory");
            Log("PASS machine installation + uninstall registration");
            var cfg=new XElement("Host",new XElement("Address",address),new XElement("AllowedPublicNetwork",network),new XElement("Port",port),
                new XElement("DataDir",data),new XElement("AutoStart",true));
            string request=Path.Combine(temp,"host-request.xml");cfg.Save(request);
            Run(Host,"--online-quiet "+Arg(request),90000);
            Check(ServiceExists()&&HasRule(),"Missing Windows service or firewall rule");
            using(var service=new ServiceController(ServiceName)) Check(service.Status==ServiceControllerStatus.Running,"SCM reports not running");
            dynamic rule=Firewall().Rules.Item(Rule);
            Check(rule.ApplicationName==Path.Combine(Program,@"runtime\node.exe")&&rule.LocalPorts==port.ToString()
                &&((string)rule.LocalAddresses).Contains(address)&&((string)rule.RemoteAddresses).Contains("LocalSubnet"),"Unexpected firewall scope");
            using(var key=Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\"+ServiceName)) {
                Check(String.Equals((string)key.GetValue("ObjectName"),@"NT AUTHORITY\LocalService",StringComparison.OrdinalIgnoreCase),"Wrong service identity");
                Check(Convert.ToInt32(key.GetValue("Start"))==2,"Automatic startup not registered");
            }
            Log("PASS online, delayed automatic startup, LocalService identity, scoped firewall at "+lan);
            Exercise();
            Run(Host,"--offline-quiet",45000);
            using(var service=new ServiceController(ServiceName)) Check(service.Status==ServiceControllerStatus.Stopped,"Offline did not stop SCM");
            Check(!HasRule(),"Offline left firewall rule");
            using(var tcp=new TcpClient()) {try{tcp.Connect(address,port);}catch(SocketException){}Check(!tcp.Connected,"Offline left port listening");}
            Run(Host,"--online-quiet "+Arg(request),90000);
            Check(!(bool)Api(local,"/api/auth/status",new CookieContainer())["setupRequired"],"Restart forgot accounts");
            Log("PASS offline closed port and rule, second online preserved accounts");
            passed=true;
        } catch(Exception e) {Log("FAIL "+e); }
        finally {
            if(owns) {
                try {
                    string id=RegProduct();
                    if(id!=null)Run(Path.Combine(Environment.SystemDirectory,"msiexec.exe"),"/x "+id+" /qn /norestart /L*v "+Arg(Path.Combine(temp,"uninstall.log")),180000);
                    Check(RegProduct()==null&&!File.Exists(Host)&&!ServiceExists()&&!HasRule(),"Uninstall cleanup failed");
                    if (Directory.Exists(Program) && (File.GetAttributes(Program)&FileAttributes.ReparsePoint)==0 &&
                        !Directory.EnumerateFileSystemEntries(Program).Any()) Directory.Delete(Program,false);
                    if(passed)Check(File.Exists(Path.Combine(data,"sop.sqlite")),"Uninstall removed user data");
                    Log("PASS uninstall removed application/service/rule, checked data retention");
                    string expected=Path.GetFullPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"PumpSopLan"));
                    Check(Path.GetFullPath(Settings)==expected&&new DirectoryInfo(Settings).Name=="PumpSopLan","Unexpected cleanup path");
                    if(Directory.Exists(Settings)) {
                        Check((File.GetAttributes(Settings)&FileAttributes.ReparsePoint)==0,"Unexpected settings link");
                        var settingsFile=Path.Combine(Settings,"host.xml");
                        if(File.Exists(settingsFile)){
                            var x=XElement.Load(settingsFile);
                            Check((string)x.Element("Address")==address&&(int)x.Element("Port")==port&&
                                String.Equals(Path.GetFullPath((string)x.Element("DataDir")),Path.GetFullPath(data),StringComparison.OrdinalIgnoreCase),"Configuration changed during test; preserving data");
                        }
                        NoLinks(Settings); Directory.Delete(Settings,true);
                    }
                } catch(Exception cleanup) {Log("CLEANUP FAILED "+cleanup);passed=false;}
            }
        }
        Log(passed?"ALL PASS":"FAILED");return passed?0:1;
    }
}
