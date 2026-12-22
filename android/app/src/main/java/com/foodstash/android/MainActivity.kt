package com.foodstash.android

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import android.app.AlertDialog
import android.app.DatePickerDialog
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.common.InputImage
import java.util.Calendar
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : ComponentActivity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val cameraWorker = Executors.newSingleThreadExecutor()
    private var provider: ProcessCameraProvider? = null
    private var scanner: BarcodeScanner? = null
    private var scanActive = false
    private var scanGeneration = 0
    private var busy = false
    private var base = ""
    private var items: List<Item> = emptyList()
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    private val scanBack = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() { stopScanner(); showInventory() }
    }
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) showScanner() else toast("Camera permission denied. You can enter a barcode manually.")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, scanBack)
        base = getPreferences(MODE_PRIVATE).getString("server", "") ?: ""
        if (base.isEmpty()) showSetup() else showInventoryAndRefresh()
    }

    override fun onDestroy() {
        stopScanner()
        worker.shutdown()
        cameraWorker.shutdown()
        super.onDestroy()
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(16), dp(12), dp(16), dp(12))
    }
    private fun screen(title: String): LinearLayout {
        root = column().apply { fitsSystemWindows = true }
        setContentView(root)
        root.addView(TextView(this).apply { text = title; textSize = 25f })
        return root
    }
    private fun label(text: String, size: Float = 16f) = TextView(this).apply {
        this.text = text; textSize = size; setPadding(0, dp(8), 0, dp(8))
    }
    private fun button(text: String, action: () -> Unit) = Button(this).apply {
        this.text = text
        setOnClickListener { if (busy) toast("Please wait for the current request.") else action() }
    }
    private fun input(hintText: String, value: String = "", numeric: Boolean = false) = EditText(this).apply {
        hint = hintText; setText(value); setSingleLine(true)
        if (numeric) inputType = InputType.TYPE_CLASS_NUMBER
    }
    private fun <T> request(mutation: Boolean = false, action: () -> T, done: (T) -> Unit) {
        if (busy) { toast("Please wait for the current request."); return }
        busy = true
        if (::status.isInitialized) status.text = "Connecting..."
        worker.execute {
            try {
                val value = action()
                runOnUiThread {
                    busy = false
                    if (!isFinishing && !isDestroyed) done(value)
                }
            } catch (e: Exception) {
                runOnUiThread {
                    busy = false
                    if (!isFinishing && !isDestroyed) {
                        val detail = e.localizedMessage ?: e.javaClass.simpleName
                        val message = if (mutation) "$detail\nThe change may have succeeded. Refresh before retrying." else detail
                        if (::status.isInitialized) status.text = message
                        AlertDialog.Builder(this).setTitle("FoodStash request failed")
                            .setMessage(message).setPositiveButton("OK", null).show()
                    }
                }
            }
        }
    }

    private fun showSetup() {
        stopScanner()
        val layout = screen("Connect to FoodStash")
        layout.addView(label("Enter the server origin, including its port. Use HTTPS on untrusted networks."))
        val address = input("http://192.168.1.10:8080", base).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        layout.addView(address)
        layout.addView(label("HTTP is unencrypted. FoodStash has no built-in authentication; do not expose it directly to the Internet."))
        status = label("")
        layout.addView(status)
        layout.addView(button("Connect") {
            val url = try { Contracts.serverUrl(address.text.toString()) } catch (e: IllegalArgumentException) {
                status.text = e.message; return@button
            }
            fun connect() {
                request(action = { FoodStashApi(url).health() }) { version ->
                    if (base != url) items = emptyList()
                    base = url
                    getPreferences(MODE_PRIVATE).edit().putString("server", base).apply()
                    showInventoryAndRefresh()
                    toast("Connected to FoodStash $version")
                }
            }
            if (url.startsWith("http://")) {
                AlertDialog.Builder(this).setTitle("Unencrypted connection")
                    .setMessage("Others on the network may read or change your inventory and see scanned barcodes. Continue only on a trusted network.")
                    .setNegativeButton("Cancel", null).setPositiveButton("Continue") { _, _ -> connect() }.show()
            } else connect()
        })
        if (base.isNotEmpty()) layout.addView(button("Back") { showInventory() })
    }

    private fun showInventoryAndRefresh() {
        showInventory()
        refresh()
    }
    private fun refresh() {
        request(action = { FoodStashApi(base).items() }) {
            items = it
            showInventory()
            status.text = "Connected to $base"
        }
    }
    private fun showInventory() {
        val layout = screen("FoodStash")
        status = label("Server: $base", 14f)
        layout.addView(status)
        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        fun action(text: String, onClick: () -> Unit) {
            actions.addView(button(text, onClick), LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        action("Scan") {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) showScanner()
            else permission.launch(Manifest.permission.CAMERA)
        }
        action("Add") { editItem(null) }
        action("Refresh") { refresh() }
        layout.addView(actions)
        layout.addView(button("Change server") { showSetup() })
        val scroll = ScrollView(this)
        val list = column()
        scroll.addView(list)
        layout.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        if (items.isEmpty()) list.addView(label("No batches to display. Add an item or refresh."))
        items.forEach { item ->
            list.addView(label("${item.name}\nExpires ${item.expiresOn}  ·  Quantity ${item.quantity}" +
                if (item.location.isNotBlank()) "  ·  ${item.location}" else "", 17f))
            val row = LinearLayout(this)
            row.addView(button("Remove 1") {
                request(mutation = true, action = { FoodStashApi(base).consume(item.id) }) {
                    status.text = "Removed one item."
                    refresh()
                }
            }, LinearLayout.LayoutParams(0, -2, 1f))
            row.addView(button("Edit") { editItem(item) }, LinearLayout.LayoutParams(0, -2, 1f))
            row.addView(button("Delete") {
                AlertDialog.Builder(this).setTitle("Delete batch?")
                    .setMessage("Delete all ${item.quantity} of ${item.name}, expiring ${item.expiresOn}?")
                    .setNegativeButton("Cancel", null).setPositiveButton("Delete") { _, _ ->
                        request(mutation = true, action = { FoodStashApi(base).delete(item.id) }) { refresh() }
                    }.show()
            }, LinearLayout.LayoutParams(0, -2, 1f))
            list.addView(row)
        }
    }

    private fun editItem(existing: Item?, scanned: String = "") {
        val form = column()
        val name = input("Product name", existing?.name ?: "")
        val barcode = input("Barcode (optional)", existing?.barcode ?: scanned, true)
        val date = input("Expiry date (YYYY-MM-DD)", existing?.expiresOn ?: "").apply {
            isFocusable = false
            setOnClickListener {
                val calendar = Calendar.getInstance()
                val parts = text.toString().split("-").mapNotNull { it.toIntOrNull() }
                if (parts.size == 3) calendar.set(parts[0], parts[1] - 1, parts[2])
                DatePickerDialog(this@MainActivity, { _, y, m, d ->
                    setText(String.format(Locale.US, "%04d-%02d-%02d", y, m + 1, d))
                }, calendar.get(Calendar.YEAR), calendar.get(Calendar.MONTH), calendar.get(Calendar.DAY_OF_MONTH)).show()
            }
        }
        val quantity = input("Quantity", existing?.quantity?.toString() ?: "1", true)
        val location = input("Location (optional)", existing?.location ?: "")
        val notes = input("Notes (optional)", existing?.notes ?: "")
        var imageUrl = existing?.imageUrl ?: ""
        var imageBarcode = existing?.barcode ?: ""
        val lookupStatus = label("")
        form.addView(name); form.addView(barcode)
        form.addView(button("Look up barcode") {
            val code = barcode.text.toString().trim()
            if (!Contracts.lookupBarcode(code)) {
                lookupStatus.text = "Lookup supports 8, 12, 13 or 14 digit food barcodes."
                return@button
            }
            lookupStatus.text = "Looking up product..."
            request(action = { FoodStashApi(base).lookup(code) }) { product ->
                if (barcode.text.toString().trim() != code) {
                    lookupStatus.text = "Barcode changed; look it up again."
                } else if (product == null) {
                    imageUrl = ""; imageBarcode = ""
                    lookupStatus.text = "Product not found. Enter its details manually."
                } else {
                    name.setText(product.getString("name"))
                    imageUrl = product.optString("image_url", "")
                    imageBarcode = code
                    lookupStatus.text = listOf(product.optString("brand"), product.optString("size"))
                        .filter { it.isNotBlank() }.joinToString(" · ").ifEmpty { "Product found." }
                }
            }
        })
        form.addView(lookupStatus)
        form.addView(date); form.addView(quantity); form.addView(location); form.addView(notes)
        val scroll = ScrollView(this).apply { addView(form) }
        val dialog = AlertDialog.Builder(this).setTitle(if (existing == null) "Add batch" else "Edit batch")
            .setView(scroll).setNegativeButton("Cancel", null).setPositiveButton("Save", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                if (busy) { toast("Please wait for the current request."); return@setOnClickListener }
                val code = barcode.text.toString().trim()
                val count = quantity.text.toString().toIntOrNull()
                if (name.text.isBlank() || count == null || count !in 1..9999 || date.text.isBlank()) {
                    lookupStatus.text = "Enter a name, expiry date and quantity from 1 to 9999."
                    return@setOnClickListener
                }
                val item = Item(existing?.id ?: 0, name.text.toString(), code, date.text.toString(), count,
                    location.text.toString(), notes.text.toString(), if (code == imageBarcode) imageUrl else "")
                request(mutation = true, action = { FoodStashApi(base).save(item) }) {
                    dialog.dismiss()
                    refresh()
                }
            }
            if (scanned.isNotEmpty()) form.getChildAt(2).performClick()
        }
        dialog.show()
    }

    private fun showScanner() {
        stopScanner()
        scanActive = true
        scanBack.isEnabled = true
        val generation = ++scanGeneration
        val scanHandled = AtomicBoolean(false)
        val activeScanner = BarcodeScanning.getClient()
        scanner = activeScanner
        val layout = screen("Scan a food barcode")
        layout.addView(label("Point the camera at an EAN or UPC barcode."))
        val preview = PreviewView(this)
        layout.addView(preview, LinearLayout.LayoutParams(-1, 0, 1f))
        layout.addView(button("Cancel") { stopScanner(); showInventory() })
        val future = ProcessCameraProvider.getInstance(this)
        future.addListener({
            if (!scanActive || scanGeneration != generation || isDestroyed) return@addListener
            try {
                provider = future.get()
                val cameraPreview = Preview.Builder().build().also { it.setSurfaceProvider(preview.surfaceProvider) }
                val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
                analysis.setAnalyzer(cameraWorker) { frame -> analyze(frame, generation, scanHandled, activeScanner) }
                provider?.unbindAll()
                provider?.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, cameraPreview, analysis)
            } catch (e: Exception) {
                stopScanner(); showInventory(); toast("Camera unavailable: ${e.localizedMessage}")
            }
        }, ContextCompat.getMainExecutor(this))
    }

    @androidx.annotation.OptIn(androidx.camera.core.ExperimentalGetImage::class)
    private fun analyze(frame: ImageProxy, generation: Int, scanHandled: AtomicBoolean, activeScanner: BarcodeScanner) {
        val image = frame.image
        if (image == null || scanHandled.get()) { frame.close(); return }
        fun reportFailure(error: Exception) {
            if (scanHandled.compareAndSet(false, true)) runOnUiThread {
                if (scanActive && scanGeneration == generation) {
                    stopScanner(); showInventory()
                    toast("Barcode scanner failed: ${error.localizedMessage}")
                }
            }
        }
        try {
            activeScanner.process(InputImage.fromMediaImage(image, frame.imageInfo.rotationDegrees))
            .addOnSuccessListener { results ->
                val code = results.firstNotNullOfOrNull { it.rawValue?.takeIf(Contracts::lookupBarcode) }
                if (code != null && scanHandled.compareAndSet(false, true)) {
                    runOnUiThread {
                        if (scanActive && scanGeneration == generation) {
                            stopScanner(); showInventory(); editItem(null, code)
                        }
                    }
                }
            }
            .addOnFailureListener { error -> reportFailure(error) }
            .addOnCompleteListener { frame.close() }
        } catch (error: RuntimeException) {
            frame.close()
            reportFailure(error)
        }
    }

    private fun stopScanner() {
        scanActive = false
        scanBack.isEnabled = false
        scanGeneration++
        provider?.unbindAll()
        provider = null
        scanner?.close()
        scanner = null
    }
}
