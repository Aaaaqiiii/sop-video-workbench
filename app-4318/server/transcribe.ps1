param([Parameter(Mandatory=$true)][string]$Wav)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
    Where-Object { $_.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
if (-not $info) { throw 'Windows zh-CN speech recognizer is unavailable.' }

$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($info)
try {
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $engine.SetInputToWaveFile($Wav)
    $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(5)
    $result = $engine.Recognize()
    if (-not $result -or -not $result.Text) { throw 'The recognizer returned no speech.' }
    @{text=$result.Text; confidence=$result.Confidence} | ConvertTo-Json -Compress
} finally {
    $engine.Dispose()
}
