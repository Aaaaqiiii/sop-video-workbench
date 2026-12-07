param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$InstallRoot
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $Executable -PathType Leaf)) { throw '部署中心可执行文件尚未生成。' }
$scratch = Join-Path ([IO.Path]::GetTempPath()) ('PumpSop-foreground-' + [guid]::NewGuid())
$null = New-Item -ItemType Directory -Path $scratch
$data = Join-Path $scratch '独立 数据'
$config = Join-Path $scratch 'host.xml'
$listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback),0
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$base = "http://127.0.0.1:$port"
$doc = New-Object Xml.XmlDocument
$root = $doc.AppendChild($doc.CreateElement('Host'))
foreach ($entry in @{Address='127.0.0.1'; Port=[string]$port; DataDir=$data}.GetEnumerator()) {
    $element = $root.AppendChild($doc.CreateElement($entry.Key))
    $element.InnerText = $entry.Value
}
$doc.Save($config)
function Start-TestHost {
    Start-Process -FilePath $Executable -ArgumentList ('--foreground "{0}" "{1}"' -f $config,$InstallRoot) -WindowStyle Hidden -PassThru
}
function Wait-TestHost($proc) {
    for ($i=0; $i -lt 100; $i++) {
        if ($proc.HasExited) { throw ('部署中心意外退出。' + (Get-Content -LiteralPath (Join-Path $data 'host.log') -ErrorAction SilentlyContinue)) }
        try {
            $state = Invoke-RestMethod "$base/api/auth/status" -TimeoutSec 1
            if ($state.local -and $state.lanDeployment) { return $state }
        } catch {}
        Start-Sleep -Milliseconds 150
    }
    throw '独立端口没有提供本机部署服务。'
}
function Stop-TestHost($proc) {
    if ($proc -and !$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
    for ($i=0; $i -lt 30; $i++) {
        $probe = New-Object Net.Sockets.TcpClient
        try { $probe.Connect('127.0.0.1',$port) } catch { return } finally { $probe.Dispose() }
        Start-Sleep -Milliseconds 100
    }
    throw '关闭部署中心后，子进程仍在监听。'
}
$process = $null
try {
    $process = Start-TestHost
    if (!(Wait-TestHost $process).setupRequired) { throw '全新数据目录未显示首次管理员设置。' }
    $another = Join-Path $scratch 'second.xml'
    $listener.Start()
    $secondPort = $listener.LocalEndpoint.Port
    $listener.Stop()
    $doc.Host.Port = [string]$secondPort
    $doc.Save($another)
    $duplicate = Start-Process -FilePath $Executable -ArgumentList ('--foreground "{0}" "{1}"' -f $another,$InstallRoot) -WindowStyle Hidden -PassThru
    try {
        if (!$duplicate.WaitForExit(5000) -or $duplicate.ExitCode -eq 0) { throw '不同端口可同时使用同一数据目录。' }
    } finally { if (!$duplicate.HasExited) { $duplicate.Kill(); $duplicate.WaitForExit() } }
    $account = @{username='hosttest'; displayName='Host test'; password=[guid]::NewGuid().ToString()} | ConvertTo-Json
    $null = Invoke-RestMethod "$base/api/accounts/bootstrap" -Method Post -Body $account -ContentType 'application/json' -Headers @{Origin=$base}
    Stop-TestHost $process
    $process = Start-TestHost
    if ((Wait-TestHost $process).setupRequired) { throw '重启后未复用该数据目录的管理员账号。' }
    Stop-TestHost $process
    Write-Output "通过：前台启动、数据目录独占、首次管理员、重启保留账号、关闭端口 $port。"
} finally {
    if ($process -and !$process.HasExited) { $process.Kill(); $process.WaitForExit() }
    $resolved = [IO.Path]::GetFullPath($scratch)
    if ([IO.Path]::GetDirectoryName($resolved) -eq ([IO.Path]::GetTempPath()).TrimEnd('\') -and [IO.Path]::GetFileName($resolved) -match '^PumpSop-foreground-[0-9a-f-]{36}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
