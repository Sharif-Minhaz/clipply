package co.lazycoders.clipply

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.view.WindowManager
import androidx.biometric.BiometricManager.Authenticators
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity

/**
 * "Lock Clipply": the app asks for the phone's fingerprint, face or screen lock (src/LockGate.tsx covers the window
 * until then). While it is on, Android keeps Clipply out of screenshots and the recent apps picture, and the home
 * screen widget stays empty. It is not encryption: the keys are in the Keystore either way.
 */
object AppLock {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("clipply.lock", Context.MODE_PRIVATE)

    fun isOn(ctx: Context): Boolean = prefs(ctx).getBoolean("on", false)

    /** On the main thread: changes the window. */
    fun set(activity: Activity, on: Boolean) {
        prefs(activity).edit().putBoolean("on", on).commit()
        protect(activity)
        if (on) ClipWidget.clear(activity) else ClipWidget.refresh(activity)
    }

    fun protect(activity: Activity) {
        if (isOn(activity)) activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    /** Without a screen lock there is nothing to ask for. Taking it away needs the old one, so that opens Clipply too. */
    fun canAsk(ctx: Context): Boolean = ctx.getSystemService(KeyguardManager::class.java).isDeviceSecure

    fun ask(activity: FragmentActivity, title: String, done: (Boolean) -> Unit) = activity.runOnUiThread {
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done(true)

            // Cancelled, or too many tries. A single unknown finger is `onAuthenticationFailed`: the prompt goes on.
            override fun onAuthenticationError(code: Int, message: CharSequence) = done(false)
        })
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle(title)
                .setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
                .build(),
        )
    }
}
