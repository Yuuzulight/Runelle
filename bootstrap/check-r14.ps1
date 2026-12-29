# Decode only the emitter's x64 subset. Treat each returning service triplet
# as indivisible so a direct edge cannot skip the save or enter the restore.
param([Parameter(Mandatory)][string]$Directory,[switch]$Limited)
$ErrorActionPreference='Stop'
$pattern='\G(?:415641FF57(?:00|08|10|18|20)415E|41FF5720|41BE.{8}|41FF(?:CE|C6)|(?:E8|E9|0F84|B8|B9).{8}|(?:05|2D|25|69C0).{8}|(?:71|79).{2}|4889E5|488B45.{2}|89442404|8945(?:80|88|90|98|A0|A8|B0|B8|C0|C8|D0|D8|E0|E8|F0|F8)|(?:03|2B|23|0FAF)45(?:80|88|90|98|A0|A8|B0|B8|C0|C8|D0|D8|E0|E8|F0|F8)|89C0|48C1E820|8B45.{2}|C2.{4}|0FAFC2|0F94C0|0F9CC0|0FB6C0|89(?:C1|C2|D1)|(?:01|29|21|39)D0|D3E8|85C0|50|55|58|59|5D|C3)'
$save='4156'
$restore='415E'
$offset=2
if ($Limited) {
  # Fixture 12 exercises all returning services and two limited loops.
  $save='41564155'
  $restore='415D415E'
  $offset=4
  $pattern=$pattern.Replace('415641FF57','4156415541FF57').Replace('415E|','415D415E|').Replace('41BE','41BD.{8}|41FFCD|41BE')
  # Only limited blobs can opt in to the shared trap, with one indivisible
  # status-3 abort sequence. Legacy unbounded decoding stays unchanged.
  $pattern=$pattern.Replace('E8|E9|0F84|B8|B9','E8|E9|0F84|0F80|B8|B9').Replace('\G(?:','\G(?:5356574156415541FF57(?:00|08|10|18|20)415D415E5F5E5B|5389C3|5689C6|5789C7|89(?:C3|C6|C7|D8|F0|F8)|(?:01|29|21)(?:D8|F0|F8)|0FAF(?:C3|C6|C7)|5B|5E|5F|39D00F(?:85|8D).{8}|B90300000041FF5720|')
}
$instruction=[regex]$pattern
$names=[ordered]@{'00'='read';'08'='write';'10'='get';'18'='put'}
foreach ($stage in 'stage2','stage3') {
  if ($Limited) { $stage="loops12-$stage" }
  $path=Join-Path $Directory "$stage.bin"
  $bytes=[IO.File]::ReadAllBytes($path)
  $hex=[BitConverter]::ToString($bytes).Replace('-','')
  $ticks=0
  if ($Limited -and !$hex.StartsWith("41BD0100000041BE00020000")) { throw "Limited entry" }
  $shared=$Limited -and $bytes.Length -ge 26 -and $hex.Substring(34,18) -eq 'B90300000041FF5720'
  if ($shared) {
    if ($bytes[12] -ne 233) { throw "$stage invalid overflow entry target" }
    $entry=[long]17+[BitConverter]::ToInt32($bytes,13)
    if ($entry -lt 26 -or $entry -ge $bytes.Length) { throw "$stage invalid overflow entry target $entry" }
  }
  $starts=[Collections.Generic.HashSet[int]]::new()
  $targets=[Collections.Generic.List[long]]::new()
  $sites=@{}
  foreach ($key in $names.Keys) { $sites[$key]=[Collections.Generic.List[string]]::new() }
  $pc=0
  while ($pc -lt $bytes.Length) {
    $m=$instruction.Match($hex,2*$pc)
    if (!$m.Success) { throw "$stage unsupported, truncated or unguarded instruction at $pc" }
    if ($m.Value -eq "41FFCD") { $ticks++ }
    [void]$starts.Add($pc)
    $next=$pc+[int]($m.Length/2)
    if ($m.Value.StartsWith('5356574156415541FF57')) {
      if (!$shared) { throw "$stage cache service wrapper requires mutable profile" }
      $key=$m.Value.Substring(20,2)
      if ($key -ne '20') { $sites[$key].Add(('0x{0:X}' -f ($pc+7))) }
    } elseif ($m.Value.StartsWith('4156')) {
      if ($shared) { throw "$stage unguarded cached-register service" }
      $key=$m.Value.Substring((2*$offset+6),2)
      if ($key -ne '20') { $sites[$key].Add(('0x{0:X}' -f ($pc+$offset))) }
    } elseif ($m.Value -match '^(?:5389C3|5689C6|5789C7|89(?:C3|C6|C7|D8|F0|F8)|(?:01|29|21)(?:D8|F0|F8)|0FAF(?:C3|C6|C7)|5B|5E|5F)$') {
      if (!$shared) { throw "$stage cache instruction requires mutable profile" }
    } elseif ($m.Value -match '^39D00F(?:85|8D)') {
      if (!$shared) { throw "$stage direct compare branch requires shared-trap profile" }
      $targets.Add([long]$next+[BitConverter]::ToInt32($bytes,($next-4)))
    } elseif ($m.Value -match '^0F80') {
      $target=[long]$next+[BitConverter]::ToInt32($bytes,($next-4))
      if (!$shared -or $target -ne 17) { throw "$stage invalid overflow target $target" }
      $targets.Add($target)
    } elseif ($m.Value -match '^(E8|E9|0F84)') {
      $targets.Add([long]$next+[BitConverter]::ToInt32($bytes,($next-4)))
    } elseif ($m.Value -match '^(71|79)') {
      $delta=[int]$bytes[$pc+1]
      if ($delta -ge 128) { $delta-=256 }
      $targets.Add($next+$delta)
    }
    $pc=$next
  }
  foreach ($target in $targets) {
    if ($target -lt 0 -or $target -ge $bytes.Length -or !$starts.Contains([int]$target)) {
      throw "$stage invalid branch or call target $target"
    }
  }
  if ($Limited -and $ticks -ne 2) { throw "Limited loop sites" }
  Write-Host "R14 $stage ticks=$ticks decoded=$($starts.Count) targets=$($targets.Count) bytes=$pc"
  $hash=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
  foreach ($key in $names.Keys) {
    $label=$names[$key]
    $count=$sites[$key].Count
    if (!$count) { throw "$stage missing R14 coverage for $label" }
    $wrapper = if ($shared) { "5356574156415541FF57${key}415D415E5F5E5B" } else { "${save}41FF57${key}${restore}" }
    Write-Host "R14 $stage sha256=$hash service=$label bytes=$wrapper count=$count calls=$($sites[$key] -join ',')"
  }
}
