# The system's media sessions as Windows' own media flyout reads them (Windows.Media.Control), for
# tests/media-controls-desktop.cjs: prints the sessions of one program as JSON, or presses one of its buttons.
#   gsmtc.ps1 <exe or app id> read
#   gsmtc.ps1 <exe or app id> play|pause|next|prev
#   gsmtc.ps1 <exe or app id> seek <seconds>
param([string]$App, [string]$Op = 'read', [double]$At = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
function Wait-Op($op, [Type]$t) {
  $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
$mgr = Wait-Op ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$mine = @($mgr.GetSessions() | Where-Object { $_.SourceAppUserModelId -eq $App })
if ($Op -eq 'read') {
  $out = foreach ($s in $mine) {
    $p = Wait-Op ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $i = $s.GetPlaybackInfo()
    $t = $s.GetTimelineProperties()
    [pscustomobject]@{
      title = $p.Title; artist = $p.Artist; album = $p.AlbumTitle; thumbnail = ($null -ne $p.Thumbnail)
      status = "$($i.PlaybackStatus)"; position = $t.Position.TotalSeconds; end = $t.EndTime.TotalSeconds
      next = $i.Controls.IsNextEnabled; prev = $i.Controls.IsPreviousEnabled
    }
  }
  ConvertTo-Json -InputObject @($out) -Compress
  exit 0
}
if (-not $mine.Count) { Write-Error "no session for $App" }
$s = $mine[0]
$call = switch ($Op) {
  'play' { $s.TryPlayAsync() }
  'pause' { $s.TryPauseAsync() }
  'next' { $s.TrySkipNextAsync() }
  'prev' { $s.TrySkipPreviousAsync() }
  'seek' { $s.TryChangePlaybackPositionAsync([long]($At * 10000000)) }
}
Wait-Op $call ([bool])
