using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;

// Console probe for test-migration.mjs. Only the supplied scratch directories are used.
internal static class TestMigration
{
    static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        string action=args[0], source=args[1];
        try {
            if (action=="select" || action=="registered") {
                Console.WriteLine(Deployment.DataFolder(source,action=="registered"?source:null));
            } else if (action=="startup" || action=="busy-port") {
                var port=new TcpListener(IPAddress.Loopback,0);
                port.Start();
                var config=new HostConfig{Address="127.0.0.1",Port=((IPEndPoint)port.LocalEndpoint).Port,DataDir=source};
                if (action!="busy-port") port.Stop();
                try {
                    using (var host=new NodeHost(config,args[2])) {
                        try { host.Start(true); }
                        catch (Exception e) { host.Log(e.Message); throw; }
                    }
                } finally { port.Stop(); }
            } else {
                string lockName=action=="locked"?"host.lock":action=="locked-db"?"sop.sqlite":null;
                using (var held=lockName==null?null:File.Open(Path.Combine(source,lockName),FileMode.Open,FileAccess.ReadWrite,FileShare.None))
                    Console.WriteLine(DataMigration.CopyToNewData(source,args[2],args[3],args[4],Directory.GetAccessControl(args[2])));
            }
            return 0;
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
