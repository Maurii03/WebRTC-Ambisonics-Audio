import Foundation
import Network
import MetaWear
import MetaWearCpp
import Combine
import CommonCrypto

// MARK: - Argument Parsing

struct BridgeConfig {
    let port: UInt16
    let simulate: Bool
    let debug: Bool
}

func parseArguments() -> BridgeConfig {
    let args = CommandLine.arguments.dropFirst()
    var port: UInt16 = 9091
    var simulate = false
    var debug = false

    var iter = args.makeIterator()
    while let arg = iter.next() {
        switch arg {
        case "--port":
            if let val = iter.next().flatMap({ UInt16($0) }) {
                port = val
            }
        case "--simulate":
            simulate = true
        case "--debug":
            debug = true
        default:
            break
        }
    }
    return BridgeConfig(port: port, simulate: simulate, debug: debug)
}

// MARK: - WebSocket Server

class WebSocketServer {
    let listener: NWListener
    var clients: [NWConnection] = []
    let queue = DispatchQueue.main
    let port: UInt16

    init(port: UInt16 = 9091) throws {
        self.port = port
        listener = try NWListener(using: .tcp, on: NWEndpoint.Port(rawValue: port)!)
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready: print("[ws] Listening on ws://0.0.0.0:\(port)")
            case .failed(let error): print("[ws] FAILED: \(error)")
            case .setup: print("[ws] Setting up...")
            case .waiting(let error): print("[ws] Waiting: \(error)")
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] conn in
            self?.handleConnection(conn)
        }
    }

    func start() { listener.start(queue: queue) }
    func stop() {
        clients.forEach { $0.cancel() }
        clients.removeAll()
        listener.cancel()
    }

    private func handleConnection(_ conn: NWConnection) {
        conn.stateUpdateHandler = { [weak self] state in
            switch state {
            case .cancelled, .failed:
                self?.removeClient(conn)
            default:
                break
            }
        }
        conn.start(queue: queue)
        // Accumulate the HTTP upgrade request — TCP may fragment it across
        // multiple segments, so we keep reading until \r\n\r\n (end of headers).
        readHTTPRequest(conn, accumulated: Data())
    }

    /// Recursively reads from `conn` until the HTTP upgrade request is complete
    /// (ends with \r\n\r\n), then performs the WebSocket handshake.
    private func readHTTPRequest(_ conn: NWConnection, accumulated: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, _, error in
            guard let self = self else { return }

            if let error = error {
                print("[ws] Read error during handshake: \(error)")
                conn.cancel()
                return
            }

            guard let chunk = data else {
                conn.cancel()
                return
            }

            var acc = accumulated
            acc.append(chunk)

            // Look for end-of-headers marker.
            guard let range = acc.range(of: Data("\r\n\r\n".utf8)) else {
                // Incomplete — wait for more data.
                self.readHTTPRequest(conn, accumulated: acc)
                return
            }

            let headerData = acc.subdata(in: 0..<range.lowerBound)
            guard let request = String(data: headerData, encoding: .utf8) else {
                conn.cancel(); return
            }

            // RFC 6455 §4.2.1: header field names are case-insensitive.
            guard let keyLine = request.components(separatedBy: "\r\n").first(where: { $0.lowercased().hasPrefix("sec-websocket-key:") }),
                  let key = keyLine.components(separatedBy: ":").last?.trimmingCharacters(in: .whitespaces) else {
                print("[ws] not a WebSocket upgrade — sending friendly page")
                // Not a WebSocket upgrade — send a friendly page for browser visits.
                let body = "<html><body><h1>AmbiRTC Head-Sensor Bridge</h1><p>This is a WebSocket endpoint. Connect from the MCU page with <code>new WebSocket('ws://127.0.0.1:9091')</code> — not a browser URL bar.</p></body></html>"
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: \(body.utf8.count)\r\n\r\n\(body)"
                conn.send(content: resp.data(using: .utf8), completion: .contentProcessed({ _ in conn.cancel() }))
                conn.send(content: resp.data(using: .utf8), completion: .contentProcessed({ _ in
                    conn.cancel()
                }))
                return
            }

            let accept = wsSHA1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
            // Build response with explicit \r\n — multiline strings drop trailing newline.
            let response = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: \(accept)\r\n\r\n"
            conn.send(content: response.data(using: .utf8), completion: .contentProcessed({ error in
                if let error = error {
                    print("[ws] Handshake send error: \(error)")
                    conn.cancel()
                    return
                }
                self.clients.append(conn)
                print("[ws] Client connected (\(self.clients.count) total)")
            }))
        }
    }

    func broadcast(text: String) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let snapshot = self.clients
            for c in snapshot {
                self.sendWS(c, text: text)
            }
        }
    }

    private func sendWS(_ conn: NWConnection, text: String) {
        guard let data = text.data(using: .utf8) else { return }
        var frame = Data([0x81])
        if data.count < 126 {
            frame.append(UInt8(data.count))
        } else if data.count < 65536 {
            frame.append(126)
            withUnsafeBytes(of: UInt16(data.count).bigEndian) { frame.append(contentsOf: $0) }
        } else {
            frame.append(127)
            withUnsafeBytes(of: UInt64(data.count).bigEndian) { frame.append(contentsOf: $0) }
        }
        frame.append(data)
        conn.send(content: frame, completion: .contentProcessed({ error in
            if let error = error {
                print("[ws] send error: \(error)")
            }
        }))
    }

    // ── Connection lifecycle ──────────────────────────────────────────

    /// Remove a client from the roster and cancel its connection.
    private func removeClient(_ conn: NWConnection) {
        queue.async { [weak self] in
            guard let self = self else { return }
            conn.cancel()
            if let idx = self.clients.firstIndex(where: { $0 === conn }) {
                self.clients.remove(at: idx)
                print("[ws] Client disconnected (\(self.clients.count) total)")
            }
        }
    }

    /// Begin reading WebSocket frames from an upgraded connection.
    /// Uses minimumIncompleteLength: 1 so the receive completes even when the
    /// client only sends a small frame (ping/close). Recursively re-arms to
    /// keep the read loop alive until the client disconnects.
    private func startReadLoop(_ conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, _, error in
            guard let self = self else { return }

            // EOF or error → client disconnected.
            if error != nil || data == nil {
                self.removeClient(conn)
                return
            }

            guard let data = data, data.count >= 2 else {
                self.removeClient(conn)
                return
            }

            let opcode = data[0] & 0x0F

            switch opcode {
            case 0x8: // Close frame — client is shutting down.
                self.sendClose(conn)
                self.removeClient(conn)
                return
            case 0x9: // Ping — respond with a pong.
                // Client frames are masked (4-byte mask at offset 2). For a
                // ping with no payload the raw data is [0x89, 0x80, m0,m1,m2,m3].
                // We echo an unmasked pong with the unmasked payload.
                let maskOffset = 2
                let maskLen = 4
                guard data.count >= maskOffset + maskLen else {
                    self.removeClient(conn)
                    return
                }
                let maskedPayload = data.dropFirst(maskOffset + maskLen)
                let mask = data.subdata(in: maskOffset..<(maskOffset + maskLen))
                var unmasked = Data(count: maskedPayload.count)
                for i in 0..<maskedPayload.count {
                    unmasked[i] = maskedPayload[maskedPayload.startIndex + i] ^ mask[i % 4]
                }
                self.sendPong(conn, payload: unmasked)
            default:
                break
            }

            // Continue reading.
            self.startReadLoop(conn)
        }
    }

    /// Send a WebSocket close frame (opcode 0x8, no payload).
    private func sendClose(_ conn: NWConnection) {
        let frame = Data([0x88, 0x00])
        conn.send(content: frame, completion: .contentProcessed({ _ in }))
    }

    /// Send a WebSocket pong frame (opcode 0xA) echoing the client's ping payload.
    private func sendPong(_ conn: NWConnection, payload: Data) {
        var frame = Data([0x8A]) // FIN + pong
        if payload.count < 126 {
            frame.append(UInt8(payload.count))
        } else if payload.count < 65536 {
            frame.append(126)
            withUnsafeBytes(of: UInt16(payload.count).bigEndian) { frame.append(contentsOf: $0) }
        } else {
            frame.append(127)
            withUnsafeBytes(of: UInt64(payload.count).bigEndian) { frame.append(contentsOf: $0) }
        }
        frame.append(contentsOf: payload)
        conn.send(content: frame, completion: .contentProcessed({ _ in }))
    }
}

func wsSHA1(_ string: String) -> String {
    let data = Data(string.utf8)
    var hash = [UInt8](repeating: 0, count: Int(CC_SHA1_DIGEST_LENGTH))
    data.withUnsafeBytes { ptr in
        _ = CC_SHA1(ptr.baseAddress, CC_LONG(data.count), &hash)
    }
    return Data(hash).base64EncodedString()
}

// MARK: - Quaternion Message Helpers

func quatMessage(w: Float, x: Float, y: Float, z: Float) -> String {
    let n = sqrt(w*w + x*x + y*y + z*z)
    let (nw, nx, ny, nz) = n > 0 ? (w/n, x/n, y/n, z/n) : (w, x, y, z)
    return "{\"type\":\"quat\",\"t\":\(Int(Date().timeIntervalSince1970*1000)),\"q\":{\"w\":\(nw),\"x\":\(nx),\"y\":\(ny),\"z\":\(nz)}}"
}

func statusMessage(connected: Bool, name: String, battery: Int = -1) -> String {
    if connected && battery >= 0 {
        return "{\"type\":\"status\",\"state\":\"connected\",\"name\":\"\(name)\",\"battery\":\(battery)}"
    }
    return "{\"type\":\"status\",\"state\":\"\(connected ? "connected" : "disconnected")\",\"name\":\"\(name)\"}"
}

// MARK: - Simulator Sensor

class SimulatorSensor {
    let wsServer: WebSocketServer
    var timer: Timer?
    var t: Double = 0
    let debug: Bool

    init(wsServer: WebSocketServer, debug: Bool = false) {
        self.wsServer = wsServer
        self.debug = debug
    }

    func start() {
        wsServer.broadcast(text: statusMessage(connected: true, name: "Simulator", battery: 100))

        timer = Timer.scheduledTimer(withTimeInterval: 0.01, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            self.t += 0.01
            let yaw = sin(self.t * 0.5) * 0.8
            let pitch = sin(self.t * 0.2) * 0.25
            let hy = yaw / 2, hp = pitch / 2
            let cy = cos(hy), sy = sin(hy)
            let cp = cos(hp), sp = sin(hp)
            let w = Float(cy * cp)
            let x = Float(cy * sp)
            let y = Float(sy * cp)
            let z = Float(-sy * sp)
            if self.debug && Int(self.t * 100) % 10 == 0 {
                let yawDeg = Int(yaw * 180 / .pi)
                let pitchDeg = Int(pitch * 180 / .pi)
                print(String(format: "[sim] t=%.2fs  yaw=%+d° pitch=%+d°  q(w=%.3f x=%.3f y=%.3f z=%.3f)",
                             self.t, yawDeg, pitchDeg, w, x, y, z))
            }
            self.wsServer.broadcast(text: quatMessage(w: w, x: x, y: y, z: z))
        }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
        wsServer.broadcast(text: statusMessage(connected: false, name: "Simulator"))
    }
}

// MARK: - MetaWear Bridge

class MetaWearBridge {
    let wsServer: WebSocketServer
    var cancellables = Set<AnyCancellable>()
    var device: MetaWear?
    var latestQuat: (w: Float, x: Float, y: Float, z: Float) = (1, 0, 0, 0)
    var quatLogCount: Int = 0
    let debug: Bool

    init(wsServer: WebSocketServer, debug: Bool = false) {
        self.wsServer = wsServer
        self.debug = debug
    }

    func run() {
        wsServer.start()
        let scanner = MetaWearScanner.shared
        print("[ble] Starting scan...")
        scanner.startScan(higherPerformanceMode: false)

        func pollDevices() {
            guard device == nil else { return }
            if let d = scanner.discoveredDevices.first?.value {
                scanner.stopScan()
                print("[ble] Found: \(d.name)")
                connectAndStream(d)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { pollDevices() }
        }
        pollDevices()
    }

    func connectAndStream(_ device: MetaWear) {
        self.device = device
        wsServer.broadcast(text: statusMessage(connected: true, name: device.name))

        device.connectPublisher()
            .mapError { $0 as Error }
            .sink(receiveCompletion: { completion in
                switch completion {
                case .finished: break
                case .failure(let e): print("[ble] Error: \(e)")
                }
            }, receiveValue: { [weak self] d in
                guard let self = self else { return }
                print("[ble] Connected. Configuring sensor fusion...")

                let mac = d.info.mac
                let smac = mac.isEmpty ? "unknown" : mac
                self.wsServer.broadcast(text: statusMessage(connected: true, name: d.name))
                print("[ble] MAC: \(smac)")

                let board = d.board
                mbl_mw_sensor_fusion_set_mode(board, MBL_MW_SENSOR_FUSION_MODE_NDOF)
                mbl_mw_sensor_fusion_set_acc_range(board, MBL_MW_SENSOR_FUSION_ACC_RANGE_16G)
                mbl_mw_sensor_fusion_set_gyro_range(board, MBL_MW_SENSOR_FUSION_GYRO_RANGE_2000DPS)

                guard let signal = mbl_mw_sensor_fusion_get_data_signal(board, MBL_MW_SENSOR_FUSION_DATA_QUATERNION) else {
                    print("[ble] No quaternion signal"); return
                }

                let ptr = Unmanaged.passUnretained(self).toOpaque()
                mbl_mw_datasignal_subscribe(signal, ptr) { ctx, dp in
                    let m = Unmanaged<MetaWearBridge>.fromOpaque(ctx!).takeUnretainedValue()
                    guard let d = dp?.pointee else { return }
                    let q: MblMwQuaternion = d.valueAs()
                    m.latestQuat = (q.w, q.x, q.y, q.z)
                    m.quatLogCount += 1
                    if m.quatLogCount % 10 == 1 {
                        let yaw = atan2(2*(q.w*q.z + q.x*q.y), 1 - 2*(q.y*q.y + q.z*q.z))
                        let pitch = asin(2*(q.w*q.y - q.z*q.x))
                        let roll = atan2(2*(q.w*q.x + q.y*q.z), 1 - 2*(q.x*q.x + q.y*q.y))
                        let ydeg = Int(yaw * 180 / .pi)
                        let pdeg = Int(pitch * 180 / .pi)
                        let rdeg = Int(roll * 180 / .pi)
                        if m.debug {
                            print(String(format: "[quat] #%d w=%.3f x=%.3f y=%.3f z=%.3f  yaw=%+d° pitch=%+d° roll=%+d°",
                                         m.quatLogCount, q.w, q.x, q.y, q.z, ydeg, pdeg, rdeg))
                        } else {
                            print(String(format: "[quat] #%d w=%.4f x=%.4f y=%.4f z=%.4f", m.quatLogCount, q.w, q.x, q.y, q.z))
                        }
                    }
                    m.wsServer.broadcast(text: quatMessage(w: q.w, x: q.x, y: q.y, z: q.z))
                }

                mbl_mw_sensor_fusion_clear_enabled_mask(board)
                mbl_mw_sensor_fusion_enable_data(board, MBL_MW_SENSOR_FUSION_DATA_QUATERNION)
                mbl_mw_sensor_fusion_write_config(board)
                mbl_mw_sensor_fusion_start(board)
                print("[ble] Sensor fusion streaming quaternions @ NDOF")
            })
            .store(in: &cancellables)
    }
}

// MARK: - Main

// Disable stdout buffering for real-time output
setbuf(stdout, nil)

let config = parseArguments()

if config.simulate {
    let server = try WebSocketServer(port: config.port)
    server.start()
    let simulator = SimulatorSensor(wsServer: server, debug: config.debug)
    simulator.start()
    print("[sim] Simulator started, streaming synthetic quaternions @ 100 Hz")
    RunLoop.main.run()
} else {
    let server = try WebSocketServer(port: config.port)
    let bridge = MetaWearBridge(wsServer: server, debug: config.debug)
    bridge.run()
    RunLoop.main.run()
}
