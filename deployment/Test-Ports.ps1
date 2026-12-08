param([Parameter(Mandatory=$true)][string]$Executable)
$ErrorActionPreference = 'Stop'
$type = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Executable).Path).GetType('HostConfig', $true)
$instance = [Activator]::CreateInstance($type, $true)
$flags = [Reflection.BindingFlags]'NonPublic,Instance'
$type.GetField('Address', $flags).SetValue($instance, '127.0.0.1')
$type.GetField('DataDir', $flags).SetValue($instance, [IO.Path]::GetTempPath())
$portField = $type.GetField('Port', $flags)
$validate = $type.GetMethod('Validate', $flags)
function Get-PortError([int]$port) {
    $portField.SetValue($instance, $port)
    try { $validate.Invoke($instance, @($true)) }
    catch { return $_.Exception.GetBaseException().Message }
}

foreach ($port in 10080,22,427,1719,2049,4190,5061,6000,6665,6669,6679,6697) {
    $errorText = Get-PortError $port
    if (!$errorText -or !$errorText.Contains([string]$port) -or !$errorText.Contains('浏览器') -or !$errorText.Contains('4320')) {
        throw "Port $port should have a browser restriction message and a usable alternative. Got [$errorText]"
    }
}
foreach ($port in -1,0,65536) {
    $errorText = Get-PortError $port
    if (!$errorText -or !$errorText.Contains('65535') -or $errorText.Contains('浏览器')) {
        throw "Port $port should have a range error. Got [$errorText]"
    }
}
foreach ($port in 2,80,443,4318,4320,6001,6664,6670,8080,10079,10081,65535) {
    $errorText = Get-PortError $port
    if ($errorText) { throw "Port $port should be accepted. Got [$errorText]" }
}
Write-Output 'Passed deployment-center port validation.'
