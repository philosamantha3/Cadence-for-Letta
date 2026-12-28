import AppKit
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
let out = URL(fileURLWithPath: CommandLine.arguments[1])
guard let mark = NSImage(contentsOfFile: "app/public/mark.svg") else {
    fatalError("Cannot read the Cadence icon")
}
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
    CGColor(colorSpace:rgb,components:[r/255,g/255,b/255,a])!
}
for size in [16,32,128,256,512] {
    for factor in [1,2] {
        let n = size*factor
        let ctx=CGContext(data:nil,width:n,height:n,bitsPerComponent:8,bytesPerRow:0,space:rgb,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.scaleBy(x:CGFloat(n)/1024,y:CGFloat(n)/1024)
        let frame=CGRect(x:98,y:100,width:828,height:828)
        ctx.setShadow(offset:CGSize(width:0,height:-12),blur:30,color:color(23,18,13,0.25))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext:ctx, flipped:false)
        mark.draw(in:frame, from:.zero, operation:.sourceOver, fraction:1)
        NSGraphicsContext.restoreGraphicsState()
        let file=out.appendingPathComponent("icon_\(size)x\(size)"+(factor==2 ? "@2x":"")+".png")
        let dst=CGImageDestinationCreateWithURL(file as CFURL,UTType.png.identifier as CFString,1,nil)!
        CGImageDestinationAddImage(dst,ctx.makeImage()!,nil)
        precondition(CGImageDestinationFinalize(dst))
    }
}
