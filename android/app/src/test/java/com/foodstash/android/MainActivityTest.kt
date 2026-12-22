package com.foodstash.android

import android.content.Context
import android.graphics.Bitmap
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 28, 35])
class MainActivityTest {
    @Test fun firstLaunchShowsSetup() {
        Robolectric.buildActivity(MainActivity::class.java).use { controller ->
            val activity = controller.setup().get()
            assertTrue(activity.window.decorView.hasText("Connect to FoodStash"))
            assertTrue(activity.window.decorView.hasText("Connect"))
        }
    }

    @Test fun savedServerAndDarkAppearanceLaunchPantry() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("""{"items":[]}"""))
            server.start()
            RuntimeEnvironment.getApplication().getSharedPreferences("MainActivity", Context.MODE_PRIVATE)
                .edit().putString("server", server.url("/").toString().trimEnd('/'))
                .putString("appearance", "dark").commit()

            Robolectric.buildActivity(MainActivity::class.java).use { controller ->
                val activity = controller.setup().get()
                assertTrue(activity.window.decorView.hasText("Your pantry"))
                val deadline = System.nanoTime() + 5_000_000_000L
                while (!activity.window.decorView.hasText("Your pantry is empty") && System.nanoTime() < deadline) {
                    shadowOf(Looper.getMainLooper()).idle()
                    Thread.sleep(10)
                }

                assertTrue(activity.window.decorView.hasText("Your pantry is empty"))
            }
        }
    }

    @Test fun savedPantryLoadsProductImageOnLaunch() {
        MockWebServer().use { server ->
            server.start()
            val image = ByteArrayOutputStream().apply {
                Bitmap.createBitmap(1024, 1024, Bitmap.Config.ARGB_8888)
                    .compress(Bitmap.CompressFormat.PNG, 100, this)
            }.toByteArray()
            server.enqueue(MockResponse().setBody("""{"items":[{"id":1,"name":"Beans","barcode":"12345678","expires_on":"2027-01-02","quantity":1,"location":"","notes":"","image_url":"${server.url("/image.png")}"}]}"""))
            server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(image)))
            RuntimeEnvironment.getApplication().getSharedPreferences("MainActivity", Context.MODE_PRIVATE)
                .edit().putString("server", server.url("/").toString().trimEnd('/')).commit()

            Robolectric.buildActivity(MainActivity::class.java).use { controller ->
                val activity = controller.setup().get()
                val deadline = System.nanoTime() + 5_000_000_000L
                while (!activity.window.decorView.hasText("Open Food Facts images: contributors, CC BY-SA") &&
                    System.nanoTime() < deadline) {
                    shadowOf(Looper.getMainLooper()).idle()
                    Thread.sleep(10)
                }
                assertTrue(activity.window.decorView.hasText("Beans"))
                assertTrue(activity.window.decorView.hasText("Open Food Facts images: contributors, CC BY-SA"))
            }
        }
    }

    private fun View.hasText(expected: String): Boolean =
        (this is TextView && text.toString() == expected) ||
            (this is ViewGroup && (0 until childCount).any { getChildAt(it).hasText(expected) })
}
