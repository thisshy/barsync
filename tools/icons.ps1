Add-Type -AssemblyName System.Drawing
$ErrorActionPreference="Stop"
$iconsDir=Join-Path $PSScriptRoot '../extension'
foreach ($size in @(16,32,48,128)) {
    $bmp=[Drawing.Bitmap]::new($size,$size)
    $g=[Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.ScaleTransform(($size/128.0),($size/128.0))
    $path=[Drawing.Drawing2D.GraphicsPath]::new()
    $path.AddArc(2,2,52,52,180,90)
    $path.AddArc(74,2,52,52,270,90)
    $path.AddArc(74,74,52,52,0,90)
    $path.AddArc(2,74,52,52,90,90)
    $path.CloseFigure()
    $green=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#006D5C'))
    $gold=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml('#FFD285'))
    $g.FillPath($green,$path)
    $g.FillPolygon($gold,[Drawing.Point[]]@('49,23','99,23','99,92','74,76','49,92'))
    $g.FillPolygon($green,[Drawing.Point[]]@('25,33','86,33','86,114','55,95','25,114'))
    $g.FillPolygon([Drawing.Brushes]::White,[Drawing.Point[]]@('29,40','79,40','79,107','54,90','29,107'))
    $bmp.Save((Join-Path $iconsDir "icon$size.png"),[Drawing.Imaging.ImageFormat]::Png)
    $green.Dispose();$gold.Dispose();$path.Dispose();$g.Dispose();$bmp.Dispose()
}
