# Synthesizes a short spoken passage to WAV and records SAPI's word-boundary events as
# ground-truth word start times. Used by lyrics-real-benchmark.mjs.
param([Parameter(Mandatory = $true)][string]$OutDir)

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice('Microsoft Zira Desktop')
$synth.Rate = -1

$text = @'
Hold me closer while the night is falling.
Every heartbeat calls your name again.
Under starlight we belong together.
And the morning finds us here.
We are singing in the wind forever.
'@

$events = New-Object System.Collections.ArrayList
$handler = [System.EventHandler[System.Speech.Synthesis.SpeakProgressEventArgs]] {
  param($sender, $e)
  [void]$events.Add([pscustomobject]@{
    text = $e.Text
    charPosition = $e.CharacterPosition
    charCount = $e.CharacterCount
    seconds = [math]::Round($e.AudioPosition.TotalSeconds, 4)
  })
}
$synth.add_SpeakProgress($handler)

$wav = Join-Path $OutDir 'speech.wav'
$synth.SetOutputToWaveFile($wav)
$synth.Speak($text)
$synth.SetOutputToNull()
$synth.remove_SpeakProgress($handler)
$synth.Dispose()

$json = $events | ConvertTo-Json
[System.IO.File]::WriteAllText((Join-Path $OutDir 'words.json'), $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "wrote $($events.Count) words to $OutDir"
