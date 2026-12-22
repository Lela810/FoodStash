package com.foodstash.android

import java.io.IOException
import javax.net.ssl.SSLPeerUnverifiedException
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class FoodStashApiTlsTest {
    @Test fun apiRejectsUntrustedServerCertificateByDefault() {
        val server = tlsServer()
        try {
            server.enqueue(MockResponse().setBody("""{"status":"ok","version":"1.0"}"""))

            assertThrows(IOException::class.java) {
                FoodStashApi(server.url("/").toString().trimEnd('/')).health()
            }
            assertEquals(0, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    @Test fun independentClientRejectsTrustedCertificateForWrongHostnameByDefault() {
        val certificate = HeldCertificate.Builder()
            .addSubjectAlternativeName("not-localhost.example")
            .build()
        val serverCertificates = HandshakeCertificates.Builder()
            .heldCertificate(certificate)
            .build()
        val trustedClientCertificates = HandshakeCertificates.Builder()
            .addTrustedCertificate(certificate.certificate)
            .build()
        val server = MockWebServer()
        server.useHttps(serverCertificates.sslSocketFactory(), false)
        server.start()
        try {
            server.enqueue(MockResponse().setBody("""{"status":"ok"}"""))
            val client = OkHttpClient.Builder()
                .sslSocketFactory(
                    trustedClientCertificates.sslSocketFactory(),
                    trustedClientCertificates.trustManager
                )
                .build()
            val request = Request.Builder().url(server.url("/")).build()

            assertThrows(SSLPeerUnverifiedException::class.java) {
                client.newCall(request).execute().use { }
            }
            assertEquals(0, server.requestCount)
        } finally {
            server.shutdown()
        }
    }

    private fun tlsServer(): MockWebServer {
        val certificate = HeldCertificate.Builder()
            .addSubjectAlternativeName("localhost")
            .build()
        val serverCertificates = HandshakeCertificates.Builder()
            .heldCertificate(certificate)
            .build()
        return MockWebServer().apply {
            useHttps(serverCertificates.sslSocketFactory(), false)
            start()
        }
    }
}
