"""Apply TableTap's approved brand assets to the generated Capacitor Android project."""
from pathlib import Path
import base64
import json
import xml.etree.ElementTree as ET

source = Path(__file__).resolve().parent
res = source.parent / 'android/app/src/main/res'
assert res.is_dir(), 'Generate Capacitor Android project first'
assets = json.loads((source / 'assets.json').read_text())
for path, content in assets.items():
    target = res / path
    target.parent.mkdir(parents=True, exist_ok=True)
    # The stock template can use PNG or WebP, but never keep both.
    for suffix in ('.webp', '.jpg', '.xml'):
        alternative = target.with_suffix(suffix)
        if alternative.exists():
            alternative.unlink()
    target.write_bytes(base64.b64decode(content))
# Explicit adaptive icons preserve the kit's actual independent layers.
for name in ('ic_launcher', 'ic_launcher_round'):
    target = res / 'mipmap-anydpi-v26' / (name + '.xml')
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text('''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
''')
styles = res / 'values/styles.xml'
tree = ET.parse(styles)
launch = tree.getroot().find("./style[@name='AppTheme.NoActionBarLaunch']")
assert launch is not None, 'Capacitor launch theme not found'
def set_item(name, value):
    row = launch.find(f"./item[@name='{name}']")
    if row is None:
        row = ET.SubElement(launch, 'item', {'name': name})
    row.text = value
# AndroidX SplashScreen supports the same brand colors and TT mark on older Android.
# Android 12+ also supports an explicit bottom branding image.
launch.set('parent', 'Theme.SplashScreen')
for item in list(launch):
    if item.get('name') in ('android:background', 'android:windowBackground'):
        launch.remove(item)
set_item('windowSplashScreenBackground', '#0B1F3B')
set_item('windowSplashScreenAnimatedIcon', '@drawable/tabletap_splash_icon')
set_item('android:windowSplashScreenBrandingImage', '@drawable/tabletap_splash_brand')
set_item('postSplashScreenTheme', '@style/AppTheme.NoActionBar')
tree.write(styles, encoding='utf-8', xml_declaration=True)
print('TableTap branded launcher and native splash installed')
