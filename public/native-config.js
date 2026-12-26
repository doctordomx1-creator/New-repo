// Native (APK) feature switches. The release workflow sets ER_NATIVE_PUSH = true only when
// android/app/google-services.json exists (Firebase configured). Without Firebase, push
// registration would crash the app, so it stays off.
window.ER_NATIVE_PUSH = false;
