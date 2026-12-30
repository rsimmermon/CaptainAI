// Regenerate the Retina Finder background with: swift scripts/dmg-background.swift
import AppKit

let width = 760.0
let height = 480.0
let scale = 2
let bitmap = NSBitmapImageRep(
  bitmapDataPlanes: nil, pixelsWide: Int(width) * scale, pixelsHigh: Int(height) * scale,
  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
)!
bitmap.size = NSSize(width: width, height: height)
let graphics = NSGraphicsContext(bitmapImageRep: bitmap)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = graphics
graphics.imageInterpolation = .high

func color(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat, _ alpha: CGFloat = 1) -> NSColor {
  NSColor(calibratedRed: red / 255, green: green / 255, blue: blue / 255, alpha: alpha)
}
func rounded(_ rect: NSRect, radius: CGFloat, fill: NSColor, stroke: NSColor? = nil) {
  let shape = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
  fill.setFill()
  shape.fill()
  if let stroke {
    stroke.setStroke()
    shape.lineWidth = 1.5
    shape.stroke()
  }
}
func label(_ value: String, x: CGFloat, y: CGFloat, size: CGFloat, weight: NSFont.Weight,
           foreground: NSColor, spacing: CGFloat = 0) {
  (value as NSString).draw(at: NSPoint(x: x, y: y), withAttributes: [
    .font: NSFont.systemFont(ofSize: size, weight: weight),
    .foregroundColor: foreground,
    .kern: spacing,
  ])
}

NSGradient(starting: color(4, 33, 49), ending: color(9, 66, 73))!
  .draw(in: NSRect(x: 0, y: 0, width: width, height: height), angle: -12)

// Let the real Finder icons remain the focal points; the artwork marks their destinations.
rounded(NSRect(x: 40, y: 112, width: 218, height: 216), radius: 28,
        fill: color(255, 255, 255, 0.07), stroke: color(162, 218, 218, 0.31))
rounded(NSRect(x: 502, y: 112, width: 218, height: 216), radius: 28,
        fill: color(232, 183, 91, 0.1), stroke: color(238, 194, 110, 0.59))

let gold = color(249, 199, 98)
let white = color(248, 250, 246)
let muted = color(178, 220, 217)
label("CAPTAINAI", x: 48, y: 439, size: 14, weight: .bold, foreground: gold, spacing: 2.2)
label("Install CaptainAI", x: 46, y: 381, size: 40, weight: .bold, foreground: white)
label("Drag the app onto Applications", x: 48, y: 346, size: 21,
      weight: .medium, foreground: muted)

label("1", x: 60, y: 293, size: 18, weight: .heavy, foreground: gold)
label("2", x: 522, y: 293, size: 18, weight: .heavy, foreground: gold)

// A bright trail and arrow make the drag direction clear without covering either icon.
for index in 0..<3 {
  let x = CGFloat(286 + index * 31)
  rounded(NSRect(x: x, y: 215, width: 13, height: 9), radius: 4.5,
          fill: color(249, 199, 98, CGFloat(0.3 + Double(index) * 0.2)))
}
rounded(NSRect(x: 377, y: 211, width: 72, height: 17), radius: 8.5, fill: gold)
let arrow = NSBezierPath()
arrow.move(to: NSPoint(x: 444, y: 241))
arrow.line(to: NSPoint(x: 481, y: 219))
arrow.line(to: NSPoint(x: 444, y: 197))
arrow.close()
gold.setFill()
arrow.fill()
label("DRAG", x: 347, y: 249, size: 15, weight: .heavy, foreground: white, spacing: 2)

rounded(NSRect(x: 215, y: 39, width: 330, height: 43), radius: 21.5,
        fill: color(255, 255, 255, 0.09), stroke: color(184, 227, 222, 0.3))
label("Drop on Applications to install", x: 264, y: 51, size: 15,
      weight: .semibold, foreground: white)

NSGraphicsContext.restoreGraphicsState()
let destination = URL(fileURLWithPath: "assets/dmg-background.png")
try bitmap.representation(using: .png, properties: [:])!.write(to: destination)
