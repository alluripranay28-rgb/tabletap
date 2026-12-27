# Background voice test build

This APK overlay receives opt-in high-priority FCM data messages, posts an ordinary actionable notification, and plays the authorized staff voice clips using a short-lived foreground media playback service when the app is backgrounded or the device is locked. It respects notification permissions, silent mode, DND and the account binding. If an uploaded clip is missing or unavailable, the device may speak the same-language fallback if that TTS language is installed. The legacy FCM format and Capacitor token registration remain supported. Force-stop, power restrictions, missing TTS voices, and network loss can prevent voice playback. This debug build is not production signed.

Test locked, background, swipe-away, foreground, muted, permission denied, account sign-out, and repeat notification cases on a real device before enabling for staff.
