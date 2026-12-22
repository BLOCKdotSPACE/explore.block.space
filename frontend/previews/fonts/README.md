# Fonts for the link-preview images

Ubuntu Sans and Ubuntu Sans Mono, the typefaces of block.space, under the
Ubuntu Font Licence 1.0 (`UBUNTU-FONT-LICENCE.txt`).

These four files are static cuts of the variable fonts (resvg does not apply
a variable font's weight axis), reduced to the characters the cards use:

| File | Cut |
|---|---|
| `UbuntuSans-Regular.ttf` | wght 400, wdth 100 |
| `UbuntuSans-Bold.ttf` | wght 700, wdth 100 |
| `UbuntuSansMono-Regular.ttf` | wght 400 |
| `UbuntuSansMono-SemiBold.ttf` | wght 600 |

Characters kept: Basic Latin (U+0020–007E), no-break space, `·`, `–`, `—`,
`…`, `₿`, `→`. A card that needs any other character needs new cuts:

    fonttools varLib.instancer UbuntuSans.ttf wght=700 wdth=100 -o bold.ttf
    pyftsubset bold.ttf --unicodes="U+0020-007E,U+00A0,U+00B7,U+2013,U+2014,U+2026,U+20BF,U+2192" \
      --layout-features='kern,liga,tnum,lnum' --output-file=UbuntuSans-Bold.ttf
