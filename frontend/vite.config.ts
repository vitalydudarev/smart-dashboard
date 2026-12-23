import { getCertificate } from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { request as httpRequest } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { type Plugin, defineConfig } from 'vite'

/**
 * Serves the dev server over HTTPS on the port after its HTTP port, so a phone on the LAN has a
 * secure context for geolocation while localhost keeps using plain HTTP. Proxies both regular
 * requests and the HMR WebSocket, since the Vite client connects to the page's own port.
 */
function httpsDevProxy(): Plugin {
  let certificate = ''

  return {
    name: 'https-dev-proxy',
    async configResolved(config) {
      certificate = await getCertificate(path.join(config.cacheDir, 'basic-ssl'))
    },
    configureServer(server) {
      const httpServer = server.httpServer
      if (!httpServer) return

      let proxy: ReturnType<typeof createHttpsServer> | undefined

      const start = () => {
        const address = httpServer.address()
        if (!address || typeof address === 'string') return
        const httpPort = address.port
        const httpsPort = httpPort + 1

        proxy = createHttpsServer({ cert: certificate, key: certificate }, (req, res) => {
          const upstream = httpRequest(
            {
              hostname: '127.0.0.1',
              port: httpPort,
              method: req.method,
              path: req.url,
              headers: req.headers,
            },
            (upstreamRes) => {
              res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
              upstreamRes.pipe(res)
            },
          )
          upstream.on('error', () => {
            if (!res.headersSent) res.writeHead(502)
            res.end()
          })
          req.pipe(upstream)
        })

        // HMR opens a WebSocket to ws(s)://<page host>:<https port>, so tunnel upgrades too.
        proxy.on('upgrade', (req, socket, head) => {
          const upstream = connect(httpPort, '127.0.0.1', () => {
            const lines = [`${req.method} ${req.url ?? '/'} HTTP/${req.httpVersion}`]
            for (let i = 0; i < req.rawHeaders.length; i += 2) {
              lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
            }
            upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
            if (head.length > 0) upstream.write(head)
            upstream.pipe(socket)
            socket.pipe(upstream)
          })
          upstream.on('error', () => socket.destroy())
          socket.on('error', () => upstream.destroy())
        })

        proxy.on('error', (error) => server.config.logger.warn(`HTTPS dev proxy: ${error.message}`))
        proxy.listen(httpsPort, () => {
          server.config.logger.info(`  ➜  HTTPS: https://localhost:${httpsPort}/`)
          for (const addresses of Object.values(networkInterfaces())) {
            for (const address of addresses ?? []) {
              if (address.family === 'IPv4' && !address.internal) {
                server.config.logger.info(`  ➜  HTTPS: https://${address.address}:${httpsPort}/`)
              }
            }
          }
        })
      }

      if (httpServer.listening) start()
      else httpServer.once('listening', start)
      httpServer.once('close', () => proxy?.close())
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), httpsDevProxy()],
  server: {
    // Forward API calls to the Go backend (see backend/main.go).
    proxy: {
      '/api': 'http://localhost:8080',
    },
    host: true,
  },
})
