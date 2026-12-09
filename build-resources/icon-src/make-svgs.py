# Mike's Quill icon: the quill is the M's first stroke, ink draws the rest.
# Run: python3 make-svgs.py  (writes macos.svg, linux.svg and small.svg next to it; PNG/ICNS come from these)
import sys, os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
GRAD='<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f3e86"/><stop offset="1" stop-color="#171c4f"/></linearGradient>'
def quill(L=540, w=84, notch=True):
    a=0.2*L
    up=f'M{a} 0 C{a+50} {-w} {L-140} {-w*1.05} {L-50} {-w*0.8} C{L-18} {-w*0.55} {L} {-w*0.25} {L} 0 Z'
    lo=f'M{a} 0 C{a+50} {w*0.85} {L-140} {w*0.9} {L-50} {w*0.68} C{L-18} {w*0.45} {L} {w*0.2} {L} 0 Z'
    cut=(f'<path d="M{L*0.46} {-w-12} L{L*0.52} {-w*0.3} L{L*0.56} {-w-12} Z M{L*0.66} {-w-12} L{L*0.7} {-w*0.4} L{L*0.74} {-w-12} Z '
         f'M{L*0.56} {w+12} L{L*0.6} {w*0.32} L{L*0.64} {w+12} Z" fill="#000"/>') if notch else ''
    return f'''<mask id="vane"><rect x="-60" y="-200" width="{L+120}" height="400" fill="#fff"/>{cut}</mask>
<g mask="url(#vane)"><path d="{up}" fill="#ff6b5b"/><path d="{lo}" fill="#e5493d"/></g>
<path d="M40 -10 L{L} -3 L{L} 3 L40 10 Z" fill="#f6f0e3"/>
<path d="M44 -15 L-34 0 L44 15 Z" fill="#141a48"/><path d="M44 -15 L-34 0 L44 0 Z" fill="#3a4699"/><path d="M40 -1.5 L0 0 L40 1.5 Z" fill="#f6f0e3" opacity="0.7"/>'''
def mark(stroke=92, shelf=True, details=True):
    m='M300 300 L512 560 L724 300 V720'
    out=f'<path d="{m}" stroke="#1f8f7f" stroke-width="{stroke}" fill="none" stroke-linecap="round" stroke-linejoin="round" transform="translate(0 12)"/>'
    out+=f'<path d="{m}" stroke="#2ec4ad" stroke-width="{stroke}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>'
    if details:
        out+='<path d="M560 470 L690 312" stroke="#bdf5ea" stroke-width="18" fill="none" stroke-linecap="round" opacity="0.6"/>'
        out+='<path d="M748 330 V600" stroke="#bdf5ea" stroke-width="18" fill="none" stroke-linecap="round" opacity="0.35"/>'
    out+=f'<g transform="translate(300 742) rotate(-90)">{quill(notch=details)}</g>'
    if shelf:
        out+='<rect x="190" y="772" width="644" height="30" rx="15" fill="#e9e0cf"/><rect x="190" y="790" width="644" height="12" rx="6" fill="#cfc4ae"/>'
    return out
def svg(tile, body, k=1.0, cy=540):
    x,r=tile
    g=f'<g transform="translate(512 {cy}) scale({k}) translate(-512 -540)">{body}</g>'
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs>{GRAD}</defs><rect x="{x}" y="{x}" width="{1024-2*x}" height="{1024-2*x}" rx="{r}" fill="url(#bg)"/>{g}</svg>'
shelf = len(sys.argv) < 2 or sys.argv[1] != 'noshelf'
open('macos.svg','w').write(svg((100,185), mark(shelf=shelf), 0.92, 530))
open('linux.svg','w').write(svg((40,200), mark(shelf=shelf), 1.05, 530))
open('small.svg','w').write(svg((24,210), mark(stroke=120, shelf=shelf, details=False), 1.12, 525))
