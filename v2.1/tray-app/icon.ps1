$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationCore
[xml]$art=Get-Content "$PSScriptRoot/../android-client/res/drawable/star.xml" -Raw
function Get-StarBrush($hex){[Windows.Media.SolidColorBrush]::new([Windows.Media.ColorConverter]::ConvertFromString($hex))}
$sizes=16,20,24,32,40,48,64,96,128,256
$buffer=[IO.MemoryStream]::new()
$w=[IO.BinaryWriter]::new($buffer)
$w.Write([uint16]0);$w.Write([uint16]1);$w.Write([uint16]$sizes.Count)
$offset=6+16*$sizes.Count
$chunks=@()
foreach($size in $sizes){
 $v=[Windows.Media.DrawingVisual]::new()
 $g=$v.RenderOpen()
 $g.PushTransform([Windows.Media.ScaleTransform]::new(($size/256),($size/256)))
 $g.DrawRoundedRectangle((Get-StarBrush '#F2EFFF'),$null,[Windows.Rect]::new(2,2,252,252),60,60)
 $g.PushTransform([Windows.Media.ScaleTransform]::new(.91,.91,128,128))
 foreach($part in $art.vector.group.group){
  $g.PushTransform([Windows.Media.RotateTransform]::new([double]$part.rotation,128,116))
  foreach($stroke in $part.path){
   $pen=[Windows.Media.Pen]::new((Get-StarBrush $stroke.strokeColor),[double]$stroke.strokeWidth)
   $g.DrawGeometry($null,$pen,[Windows.Media.Geometry]::Parse($stroke.pathData))
  }
  $g.Pop()
 }
 $spark=$art.vector.group.path
 $g.DrawGeometry((Get-StarBrush $spark.fillColor),$null,[Windows.Media.Geometry]::Parse($spark.pathData))
 $g.Pop();$g.Pop();$g.Close()
 $bmp=[Windows.Media.Imaging.RenderTargetBitmap]::new($size,$size,96,96,[Windows.Media.PixelFormats]::Pbgra32)
 $bmp.Render($v)
 $png=[Windows.Media.Imaging.PngBitmapEncoder]::new()
 $png.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp))
 $s=[IO.MemoryStream]::new();$png.Save($s)
 $chunks+=,($s.ToArray())
 if($size -eq 256){[IO.File]::WriteAllBytes("$PSScriptRoot/../ui-preview/star-win.png",$s.ToArray())}
 $w.Write([byte]($size%256));$w.Write([byte]($size%256));$w.Write([uint16]0);$w.Write([uint16]1);$w.Write([uint16]32)
 $w.Write([int]$s.Length);$w.Write([int]$offset);$offset+=$s.Length
}
foreach($chunk in $chunks){$w.Write([byte[]]$chunk)}
[IO.File]::WriteAllBytes("$PSScriptRoot/Star.ico",$buffer.ToArray())
