import { getCertificate } from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { request as httpRequest } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { type AddressInfo, connect, createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { type Plugin, defineConfig } from 'vite'

/** The port the app is served on, for both HTTP and HTTPS. */
const PUBLIC_PORT = 5173

/** A free loopback port for Vite's own server, which the dual-protocol front proxies to. */
function ephemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

/**
 * Puts one TCP listener in front of Vite that routes TLS connections (which start with byte 0x16)
 * to an HTTPS terminator and everything else to Vite's HTTP server. That lets the dev server serve
 * plain HTTP for desktop browsers and HTTPS, which phones need for geolocation, on the same port.
 */
function dualProtocolDevServer(): Plugin {
  let certificate = ''

  return {
    name: 'dual-protocol-dev-server',
    async configResolved(config) {
      certificate = await getCertificate(path.join(config.cacheDir, 'basic-ssl'))
    },
    configureServer(server) {
      const httpServer = server.httpServer
      if (!httpServer) return
      const { logger } = server.config

      let publicPort = PUBLIC_PORT
      let closing = false
      let closeFront: (() => void) | undefined

      server.printUrls = () => {
        logger.info('')
        logger.info(`  ➜  Local:   http://localhost:${publicPort}/`)
        logger.info(`  ➜  Local:   https://localhost:${publicPort}/`)
        for (const addresses of Object.values(networkInterfaces())) {
          for (const address of addresses ?? []) {
            if (address.family === 'IPv4' && !address.internal) {
              logger.info(`  ➜  Network: http://${address.address}:${publicPort}/`)
              logger.info(`  ➜  Network: https://${address.address}:${publicPort}/`)
            }
          }
        }
      }

      httpServer.once('close', () => {
        closing = true
        closeFront?.()
      })

      const start = async () => {
        const address = httpServer.address()
        if (!address || typeof address === 'string') return
        const internalPort = address.port

        // Terminates TLS and forwards the HTTP requests and HMR WebSocket to Vite.
        const tlsProxy = createHttpsServer({ cert: certificate, key: certificate }, (req, res) => {
          const upstream = httpRequest(
            {
              hostname: '127.0.0.1',
              port: internalPort,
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

        tlsProxy.on('upgrade', (req, socket, head) => {
          const upstream = connect(internalPort, '127.0.0.1', () => {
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

        const tlsAddress = await new Promise<AddressInfo | null>((resolve, reject) => {
          tlsProxy.once('error', reject)
          tlsProxy.listen(0, '127.0.0.1', () => {
            const bound = tlsProxy.address()
            resolve(typeof bound === 'object' ? bound : null)
          })
        })
        if (!tlsAddress) return
        if (closing) {
          tlsProxy.close()
          return
        }
        const tlsPort = tlsAddress.port

        const sockets = new Set<Socket>()
        const createFront = () =>
          createNetServer((socket) => {
            sockets.add(socket)
            socket.once('close', () => sockets.delete(socket))
            socket.once('data', (first) => {
              socket.pause()
              const targetPort = first[0] === 0x16 ? tlsPort : internalPort
              const upstream = connect(targetPort, '127.0.0.1')
              const destroy = () => {
                socket.destroy()
                upstream.destroy()
              }
              upstream.once('connect', () => {
                upstream.write(first)
                socket.pipe(upstream)
                upstream.pipe(socket)
                socket.resume()
              })
              upstream.on('error', destroy)
              socket.on('error', destroy)
            })
          })

        const listenFront = (port: number, attempt: number): Promise<NetServer> => {
          const front = createFront()
          return new Promise((resolve, reject) => {
            front.once('error', (error: NodeJS.ErrnoException) => {
              if (!closing && error.code === 'EADDRINUSE' && attempt < 20) {
                void listenFront(port + 1, attempt + 1).then(resolve, reject)
                return
              }
              reject(error)
            })
            front.listen(port, () => {
              if (closing) {
                front.close()
                reject(new Error('server closed'))
                return
              }
              publicPort = port
              resolve(front)
            })
          })
        }

        let front: NetServer
        try {
          front = await listenFront(PUBLIC_PORT, 0)
        } catch (error) {
          tlsProxy.close()
          if (!closing) logger.error(`Could not start dev server on port ${PUBLIC_PORT}: ${String(error)}`)
          return
        }

        closeFront = () => {
          for (const socket of sockets) socket.destroy()
          front.close()
          tlsProxy.close()
        }
        if (closing) {
          closeFront()
          return
        }
        if (publicPort !== PUBLIC_PORT) server.printUrls()
      }

      if (httpServer.listening) void start()
      else httpServer.once('listening', () => void start())
    },
  }
}

// https://vite.dev/config/
export default defineConfig(async ({ command }) => ({
  plugins: [react(), dualProtocolDevServer()],
  server: {
    // Vite listens on loopback only; dualProtocolDevServer fronts it on PUBLIC_PORT.
    host: '127.0.0.1',
    port: command === 'serve' ? await ephemeralPort() : 5173,
    strictPort: true,
    // Forward API calls to the Go backend (see backend/main.go).
    proxy: {
      '/api': 'http://localhost:8080',
    },
  },
}))
