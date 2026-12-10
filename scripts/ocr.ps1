param([Parameter(Mandatory=$true)][string]$Path)

# 用 Windows 自带 OCR 引擎（Windows.Media.Ocr）提取图片文字。
# 只在评测/本地调试时使用，不联网、不依赖第三方库。
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing

$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
  Select-Object -First 1

function Await($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}

$full = (Resolve-Path -LiteralPath $Path).Path

# 小图先放大两倍：Windows OCR 对小字号中文识别率很差
$target = $full
$src = [System.Drawing.Image]::FromFile($full)
try {
  if ($src.Width -lt 1400) {
    $scale = 2
    $w = [int]($src.Width * $scale)
    $h = [int]($src.Height * $scale)
    $big = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($big)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($src, 0, 0, $w, $h)
    $g.Dispose()
    $target = Join-Path $env:TEMP ("ocr-up-" + [guid]::NewGuid().ToString("N") + ".png")
    $big.Save($target, [System.Drawing.Imaging.ImageFormat]::Png)
    $big.Dispose()
  }
} finally { $src.Dispose() }

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($target)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])

$engine = $null
foreach ($tag in @("zh-Hans-CN", "en-US")) {
  $lang = New-Object Windows.Globalization.Language $tag
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
  if ($null -ne $engine) { break }
}
if ($null -eq $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if ($null -eq $engine) { Write-Error "NO_OCR_ENGINE"; exit 1 }

$result = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
$lines = @()
foreach ($line in $result.Lines) { $lines += $line.Text }
$out = $lines -join "`n"

if ($target -ne $full) { Remove-Item -LiteralPath $target -ErrorAction SilentlyContinue }
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$bytes = [System.Text.Encoding]::UTF8.GetBytes($out)
[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
