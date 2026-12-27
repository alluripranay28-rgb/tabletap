from pathlib import Path
import shutil
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parent.parent
java = root / "android/app/src/main/java/com/tabletap/business"
java.mkdir(parents=True, exist_ok=True)
for p in (root / "native-voice").glob("*.java"):
    shutil.copyfile(p, java / p.name)
manifest = root / "android/app/src/main/AndroidManifest.xml"
a = "{http://schemas.android.com/apk/res/android}"
t = "{http://schemas.android.com/tools}"
ET.register_namespace("android", a[1:-1])
ET.register_namespace("tools", t[1:-1])
tree = ET.parse(manifest)
doc = tree.getroot()
app = doc.find("application")
assert app is not None
for permission in ("android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK", "android.permission.WAKE_LOCK", "android.permission.POST_NOTIFICATIONS"):
    if not any(e.get(a+"name")==permission for e in doc.findall("uses-permission")):
        ET.SubElement(doc,"uses-permission",{a+"name":permission})
for permission in ("android.permission.BLUETOOTH", "android.permission.BLUETOOTH_ADMIN", "android.permission.BLUETOOTH_CONNECT", "android.permission.INTERNET"):
    if not any(e.get(a+"name")==permission for e in doc.findall("uses-permission")):
        attrs={a+"name":permission}
        if permission in ("android.permission.BLUETOOTH","android.permission.BLUETOOTH_ADMIN"): attrs[a+"maxSdkVersion"]="30"
        ET.SubElement(doc,"uses-permission",attrs)
for name in ("com.capacitorjs.plugins.pushnotifications.MessagingService", ".VoiceMessagingService", ".VoicePlaybackService"):
    for old in list(app.findall("service")):
        if old.get(a+"name")==name: app.remove(old)
ET.SubElement(app,"service",{a+"name":"com.capacitorjs.plugins.pushnotifications.MessagingService",t+"node":"remove"})
receiver=ET.SubElement(app,"service",{a+"name":".VoiceMessagingService",a+"exported":"false"})
f=ET.SubElement(receiver,"intent-filter")
ET.SubElement(f,"action",{a+"name":"com.google.firebase.MESSAGING_EVENT"})
ET.SubElement(app,"service",{a+"name":".VoicePlaybackService",a+"exported":"false",a+"foregroundServiceType":"mediaPlayback"})
# Android 11+ package visibility for installed TTS engines.
queries=doc.find("queries")
if queries is None: queries=ET.SubElement(doc,"queries")
if not any(e.get(a+"name")=="android.intent.action.TTS_SERVICE" for e in queries.findall("intent/action")):
    ET.SubElement(ET.SubElement(queries,"intent"),"action",{a+"name":"android.intent.action.TTS_SERVICE"})
tree.write(manifest, encoding="utf-8", xml_declaration=True)
print("Native voice overlay applied")

# Capacitor's plugin declares Firebase as an implementation dependency, which
# is not exposed to the app's Java compiler. Add it explicitly to the app.
gradle = root / "android/app/build.gradle"
g = gradle.read_text()
marker = "implementation 'com.google.firebase:firebase-messaging:24.1.0'"
if marker not in g:
    with gradle.open("a") as out:
        out.write("\ndependencies { " + marker + " }\n")
