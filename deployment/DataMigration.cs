using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

internal static class DataMigration
{
    private static readonly string[] Folders = { "uploads", "media", "temp", "detail-cache", "detail-cache-preview" };
    private static readonly string[] Files = { "sop.sqlite-wal", "sop.sqlite-journal", "deepseek.key", "host.log", "host.log.1" };
    internal const string ContainerName = "PumpSop迁移";
    private const string Pending = "workbench.initializing", Initialized = "workbench.initialized", Imported = "workbench.imported";

    private static FileAttributes? Attributes(string path)
    {
        try { return File.GetAttributes(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }

    internal static bool HasDatabase(string path,bool allowPending=false)
    {
        var database = Attributes(Path.Combine(path,"sop.sqlite"));
        if (database.HasValue) {
            if ((database.Value & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new InvalidDataException("sop.sqlite 必须是普通数据库文件。请选择完整的工作台副本。");
            if (new FileInfo(Path.Combine(path,"sop.sqlite")).Length==0)
                throw new InvalidDataException("sop.sqlite 是空文件。请从下线后的原数据目录重新复制。");
            return true;
        }
        foreach (var name in new[] { "sop.sqlite-wal", "sop.sqlite-shm", "sop.sqlite-journal", "uploads", "media", "temp",
            "detail-cache", "detail-cache-preview", "deepseek.key", Initialized, Imported })
            if (Attributes(Path.Combine(path,name)).HasValue)
                throw new InvalidDataException("所选目录缺少 sop.sqlite。请在原主机下线后完整复制工作台数据目录。");
        if (!(allowPending && File.Exists(Path.Combine(path,Pending)))) {
            foreach (var name in new[] { "host.lock", "host.log", "host.log.1", Pending })
                if (Attributes(Path.Combine(path,name)).HasValue)
                    throw new InvalidDataException("所选目录缺少 sop.sqlite。请检查原主机的完整数据副本。");
        }
        return false;
    }

    private static void Flag(string path,string name)
    {
        string marker=Path.Combine(path,name);
        try { using (File.Open(marker,FileMode.CreateNew,FileAccess.Write,FileShare.Read)) {} }
        catch (IOException) { if (!File.Exists(marker)) throw; }
    }
    internal static void MarkNew(string path) { Flag(path,Pending); }
    internal static void RequirePendingStart(string path)
    {
        if (!File.Exists(Path.Combine(path,Pending)))
            throw new InvalidDataException("已登记的数据目录缺少 sop.sqlite。请检查磁盘，或选择完整的工作台副本：" + path);
    }
    internal static void MarkInitialized(string path)
    {
        Flag(path,Initialized);
        File.Delete(Path.Combine(path,Pending));
    }

    internal static bool ImportedHere(string path)
    {
        if (!String.Equals(Path.GetFileName(Path.GetDirectoryName(path)),ContainerName,StringComparison.OrdinalIgnoreCase)) return false;
        string marker=Path.Combine(path,Imported);
        if (!File.Exists(marker)) return false;
        using (var stream=new FileStream(OpenSource(marker,false),FileAccess.Read)) {
            if (stream.Length>4096) return false;
            using (var reader=new StreamReader(stream)) {
                try { return String.Equals(HostConfig.Unprotect(reader.ReadToEnd()),path,StringComparison.OrdinalIgnoreCase); }
                catch (CryptographicException) { return false; }
                catch (FormatException) { return false; }
            }
        }
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfoByHandle
    {
        public FileAttributes Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    private static extern SafeFileHandle CreateFile(string name,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file,out FileInfoByHandle info);

    // Inspect the opened object itself. Deny concurrent writes/deletes while reading it.
    private static SafeFileHandle OpenSource(string path,bool directory)
    {
        var handle = CreateFile(path,directory ? 0x80u : 0x80000000u,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
        if (handle.IsInvalid) {
            int error = Marshal.GetLastWin32Error(); handle.Dispose();
            if (error==32 || error==33) throw new IOException("源数据正在使用。请先下线原工作台并关闭占用文件的程序：" + path);
            throw new IOException("无法读取源文件：" + path + "（" + new Win32Exception(error).Message + "）");
        }
        FileInfoByHandle info;
        if (!GetFileInformationByHandle(handle,out info)) {
            int error = Marshal.GetLastWin32Error(); handle.Dispose(); throw new Win32Exception(error);
        }
        if ((info.Attributes & FileAttributes.ReparsePoint)!=0 || (!directory && info.Links!=1) ||
            ((info.Attributes & FileAttributes.Directory)!=0)!=directory) {
            handle.Dispose(); throw new InvalidDataException("不能迁移链接或类型异常的文件：" + path);
        }
        return handle;
    }

    private static void CopyStream(FileStream input,string target)
    {
        using (var output = new FileStream(target,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
            input.CopyTo(output);
            if (output.Length!=input.Length) throw new IOException("复制文件不完整：" + target);
            output.Flush(true);
        }
    }

    private static void CopyEntry(string source,string target,bool directory)
    {
        using (var handle=OpenSource(source,directory)) {
            if (directory) {
                Directory.CreateDirectory(target);
                foreach (string entry in Directory.EnumerateFileSystemEntries(source)) {
                    string name=Path.GetFileName(entry);
                    if (name.EndsWith(".") || name.EndsWith(" ") || name.IndexOfAny(Path.GetInvalidFileNameChars())>=0)
                        throw new InvalidDataException("无效的源文件名：" + name);
                    CopyEntry(entry,Path.Combine(target,name),(File.GetAttributes(entry)&FileAttributes.Directory)!=0);
                }
            } else using (var stream=new FileStream(handle,FileAccess.Read)) CopyStream(stream,target);
        }
    }

    internal static void Verify(string node,string script,string stage,bool databaseOnly)
    {
        var info = new ProcessStartInfo(node,"--no-warnings " + Deployment.Quote(script) + " " + Deployment.Quote(stage) +
            (databaseOnly ? " --database-only" : "")) {
            UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Path.GetDirectoryName(script),
            RedirectStandardError=true,StandardErrorEncoding=Encoding.UTF8
        };
        info.EnvironmentVariables.Clear();
        string windows=Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        info.EnvironmentVariables["SystemRoot"]=windows; info.EnvironmentVariables["WINDIR"]=windows;
        info.EnvironmentVariables["PATH"]=Environment.SystemDirectory;
        using (var process=Process.Start(info)) {
            string error=process.StandardError.ReadToEnd(); process.WaitForExit();
            if (process.ExitCode!=0) throw new InvalidDataException("旧库校验失败。请下线后重新复制完整的数据目录。\n" + error.Trim());
        }
    }

    // The caller pins the protected container. Only its fully verified 'data' child can be configured.
    internal static string CopyToNewData(string source,string container,string node,string script,DirectorySecurity permissions)
    {
        string target=Path.Combine(container,"data");
        if (Attributes(target).HasValue) throw new IOException("已存在迁移后的工作台：" + target +
            "\n要继续使用已迁移的数据，请直接选择上述目录。要导入另一份备份，请将完整备份复制到新的位置后选择。");
        if (!HasDatabase(source)) throw new InvalidDataException("请选择含 sop.sqlite 的工作台数据目录。");
        string stage=Path.Combine(container,".import-" + Guid.NewGuid().ToString("N"));
        string hostLock=Path.Combine(source,"host.lock"), db=Path.Combine(source,"sop.sqlite");
        using (var root=OpenSource(source,true))
        using (var guard=Attributes(hostLock).HasValue?OpenSource(hostLock,false):null)
        using (var database=new FileStream(OpenSource(db,false),FileAccess.Read)) {
            Directory.CreateDirectory(stage,permissions);
            try {
                CopyStream(database,Path.Combine(stage,"sop.sqlite"));
                // SQLite regenerates -shm from the copied database and WAL on the new machine.
                foreach (var name in Files)
                    if (Attributes(Path.Combine(source,name)).HasValue) CopyEntry(Path.Combine(source,name),Path.Combine(stage,name),false);
                foreach (var name in Folders)
                    if (Attributes(Path.Combine(source,name)).HasValue) CopyEntry(Path.Combine(source,name),Path.Combine(stage,name),true);
                Verify(node,script,stage,false);
                File.WriteAllText(Path.Combine(stage,Imported),HostConfig.Protect(target));
                Directory.Move(stage,target);
            } finally {
                if (Directory.Exists(stage)) Directory.Delete(stage,true);
            }
        }
        return target;
    }
}
