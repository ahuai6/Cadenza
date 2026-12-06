package app.cadenza

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The key the host's credential store encrypts with (android/host/main.cjs keystoreVault, the desktop's safeStorage):
 * 32 random bytes, kept in the app's preferences wrapped by a key that never leaves the Android Keystore. Node gets the
 * unwrapped key at start, in its environment.
 */
object VaultKey {
    private const val ALIAS = "cadenza-vault"
    private const val PREFS = "vault"
    private const val WRAPPED = "wrapped"
    private const val GCM_TAG_BITS = 128

    fun get(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val stored = prefs.getString(WRAPPED, null)
        if (stored != null) {
            runCatching { return Base64.encodeToString(unwrap(Base64.decode(stored, Base64.NO_WRAP)), Base64.NO_WRAP) }
            // (the Keystore's key is gone — a restored backup, a reset lock screen: the credentials kept with the old key
            // cannot be read, and the sources ask for a sign-in again)
        }
        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
        prefs.edit().putString(WRAPPED, Base64.encodeToString(wrap(raw), Base64.NO_WRAP)).apply()
        return Base64.encodeToString(raw, Base64.NO_WRAP)
    }

    private fun keystoreKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as SecretKey?)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    private fun wrap(raw: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, keystoreKey()) }
        return cipher.iv + cipher.doFinal(raw)
    }

    private fun unwrap(data: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(GCM_TAG_BITS, data, 0, 12))
        return cipher.doFinal(data, 12, data.size - 12)
    }
}
