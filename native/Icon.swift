import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
let out = URL(fileURLWithPath: CommandLine.arguments[1])
let rgb = CGColorSpaceCreateDeviceRGB()
func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
    CGColor(colorSpace:rgb,components:[r/255,g/255,b/255,a])!
}
for size in [16,32,128,256,512] {
    for factor in [1,2] {
        let n = size*factor
        let ctx=CGContext(data:nil,width:n,height:n,bitsPerComponent:8,bytesPerRow:0,space:rgb,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.scaleBy(x:CGFloat(n)/1024,y:CGFloat(n)/1024)
        let frame=CGRect(x:98,y:100,width:828,height:828)
        let shape=CGPath(roundedRect:frame,cornerWidth:191,cornerHeight:191,transform:nil)
        ctx.saveGState()
        ctx.setShadow(offset:CGSize(width:0,height:-12),blur:30,color:color(10,33,38,0.32))
        ctx.addPath(shape);ctx.setFillColor(color(22,54,57));ctx.fillPath()
        ctx.restoreGState()
        ctx.addPath(shape);ctx.clip()
        let bg=CGGradient(colorsSpace:rgb,colors:[color(34,106,99),color(19,52,56),color(12,31,44)] as CFArray,locations:[0,0.63,1])!
        ctx.drawLinearGradient(bg,start:CGPoint(x:300,y:950),end:CGPoint(x:680,y:75),options:[.drawsBeforeStartLocation,.drawsAfterEndLocation])
        let wave=CGMutablePath()
        for (i,h) in [126,314,538,240,112].enumerated() {
            let x=252+i*130
            wave.addRoundedRect(in:CGRect(x:x-42,y:512-h/2,width:84,height:h),cornerWidth:42,cornerHeight:42)
        }
        ctx.addPath(wave);ctx.clip()
        let glow=CGGradient(colorsSpace:rgb,colors:[color(224,255,227),color(103,242,198),color(110,197,255)] as CFArray,locations:[0,0.57,1])!
        ctx.drawLinearGradient(glow,start:CGPoint(x:408,y:800),end:CGPoint(x:640,y:250),options:[.drawsBeforeStartLocation,.drawsAfterEndLocation])
        let file=out.appendingPathComponent("icon_\(size)x\(size)"+(factor==2 ? "@2x":"")+".png")
        let dst=CGImageDestinationCreateWithURL(file as CFURL,UTType.png.identifier as CFString,1,nil)!
        CGImageDestinationAddImage(dst,ctx.makeImage()!,nil)
        precondition(CGImageDestinationFinalize(dst))
    }
}
