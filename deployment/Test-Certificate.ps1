# The helper uses .NET Framework 4.8, the same runtime as the desktop deployment center.
param([Parameter(Mandatory=$true)][string]$InstallRoot)
$ErrorActionPreference = 'Stop'
$hostBinary = Join-Path $InstallRoot 'SopHost.exe'
$node = Join-Path $InstallRoot 'runtime/node.exe'
$folder = Join-Path ([IO.Path]::GetTempPath()) ('PumpSop-cert-test-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($folder)
$server = $null
$path = $null
$certType = [Reflection.Assembly]::LoadFrom($hostBinary).GetType('LanCertificate',$true)
try {
    $ip = [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
        Where-Object { $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -notin 'Loopback','Tunnel' } |
        ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
        Where-Object { $_.Address.AddressFamily -eq 'InterNetwork' -and !$_.Address.ToString().StartsWith('169.254.') } |
        Select-Object -First 1 -ExpandProperty Address
    if (!$ip) { throw 'No LAN IPv4 address' }
    $public = Join-Path $folder 'site.cer'
    $probe = Join-Path $folder 'CertificateProbe.exe'
    & (Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe') /nologo /platform:x64 "/out:$probe" (Join-Path $PSScriptRoot 'CertificateProbe.cs')
    if ($LASTEXITCODE) {throw 'CertificateProbe compilation failed'}
    $generated = @(& $probe $hostBinary $ip.ToString() $public)
    if ($LASTEXITCODE -or $generated.Count -ne 3) { throw 'Certificate generation failed' }
    $digest = $generated[0].Trim([char]0xfeff); $path = $generated[1]
    if ($digest -ne (Get-FileHash -LiteralPath $public -Algorithm SHA256).Hash) { throw 'CA fingerprint mismatch' }
    $socket = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Any),0
    $socket.Start()
    $port = $socket.LocalEndpoint.Port
    $socket.Stop()
    $cfg = New-Object Xml.XmlDocument
    $root = $cfg.AppendChild($cfg.CreateElement('Host'))
    foreach ($item in @{Address=$ip.ToString();Port=$port;Pfx=$path;DataDir=(Join-Path $folder 'data')}.GetEnumerator()) {
        $el = $root.AppendChild($cfg.CreateElement($item.Key)); $el.InnerText = $item.Value
    }
    $config = Join-Path $folder 'host.xml'
    $cfg.Save($config)
    $start = New-Object Diagnostics.ProcessStartInfo $hostBinary,('--foreground "{0}"' -f $config)
    $start.UseShellExecute = $false; $start.CreateNoWindow = $true
    $start.EnvironmentVariables['SOP_TLS_PASSPHRASE'] = $generated[2]
    $server = [Diagnostics.Process]::Start($start)
    $js = @'
const {readFileSync}=require("node:fs");
const {X509Certificate}=require("node:crypto");
const assert=require("node:assert/strict");
const https=require("node:https");
const [cert,url]=process.argv.slice(2);
const ca=new X509Certificate(readFileSync(cert)).toString();
function status(options){return new Promise((resolve,reject)=>{
 const request=https.get(url,options,r=>{let body="";r.on("data",b=>body+=b);r.on("end",()=>resolve(JSON.parse(body)));});
 request.on("error",reject);
});}
(async()=>{
 const result=await status({ca});
 assert.equal(result.lanDeployment,true);assert.equal(result.local,false);
 await assert.rejects(status({}),err=>["UNABLE_TO_VERIFY_LEAF_SIGNATURE","UNABLE_TO_GET_ISSUER_CERT_LOCALLY","SELF_SIGNED_CERT_IN_CHAIN"].includes(err.code));
 await assert.rejects(status({ca,servername:"other.invalid"}),err=>err.code==="ERR_TLS_CERT_ALTNAME_INVALID");
})().catch(e=>{console.error(e);process.exitCode=1;});
'@
    $check = Join-Path $folder 'check.cjs'
    [IO.File]::WriteAllText($check,$js)
    $online = $false
    for ($i=0; $i -lt 100; $i++) {
        if ($server.HasExited) {throw ('TLS host failed: '+ (Get-Content -LiteralPath (Join-Path $folder 'data\host.log') -ErrorAction SilentlyContinue))}
        try {
            $state=Invoke-RestMethod ('http://127.0.0.1:{0}/api/auth/status' -f $port) -TimeoutSec 1
            if ($state.local -and $state.lanDeployment) { $online=$true; break }
        } catch {}
        Start-Sleep -Milliseconds 120
    }
    if (!$online) {throw 'Local bootstrap failed'}
    & $node $check $public ('https://{0}:{1}/api/auth/status' -f $ip,$port)
    if ($LASTEXITCODE) {throw 'Certificate verification failed'}
    Write-Output 'PASS: generated CA fingerprint, trusted LAN HTTPS, rejected untrusted CA and wrong hostname, loopback-only HTTP bootstrap.'
} finally {
    if ($server -and !$server.HasExited) { $server.Kill(); $server.WaitForExit() }
    if ($path) { $certType.GetMethod('Discard').Invoke($null,[object[]]@([string]$path)) }
    $target = [IO.Path]::GetFullPath($folder)
    if ([IO.Path]::GetDirectoryName($target) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and [IO.Path]::GetFileName($target).StartsWith('PumpSop-cert-test-')) {
        Remove-Item -LiteralPath $target -Recurse -Force
    }
}
