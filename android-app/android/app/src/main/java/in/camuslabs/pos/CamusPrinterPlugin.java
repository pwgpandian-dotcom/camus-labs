package in.camuslabs.pos;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * Direct printing for Camus POS:
 *  - Wi-Fi / LAN thermal printers: raw ESC/POS over TCP port 9100 (no helper app).
 *  - Paired Bluetooth printers: classic Bluetooth (SPP), the connection is kept open and re-opened on failure.
 * Every print job runs on its own background thread per printer, so the POS screen never waits on a printer.
 */
@CapacitorPlugin(
    name = "CamusPrinter",
    permissions = {
        @Permission(alias = "bt", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
        @Permission(alias = "btOld", strings = { Manifest.permission.BLUETOOTH, Manifest.permission.BLUETOOTH_ADMIN })
    }
)
public class CamusPrinterPlugin extends Plugin {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final Map<String, ExecutorService> queues = new HashMap<>();
    private final Map<String, BluetoothSocket> btSockets = new HashMap<>();

    private synchronized ExecutorService queue(String key) {
        ExecutorService q = queues.get(key);
        if (q == null) { q = Executors.newSingleThreadExecutor(); queues.put(key, q); }
        return q;
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("native", true);
        r.put("version", 1);
        r.put("ip", localIp());
        call.resolve(r);
    }

    /* ---------- Wi-Fi / LAN ---------- */
    @PluginMethod
    public void netPrint(PluginCall call) {
        final String host = call.getString("host", "").trim();
        final int port = call.getInt("port", 9100);
        final String data = call.getString("data", "");
        if (host.isEmpty()) { call.reject("Enter the Wi-Fi printer IP address."); return; }
        queue("net:" + host).submit(() -> {
            Exception last = null;
            for (int attempt = 0; attempt < 2; attempt++) {     // one quiet retry (printer waking up / Wi-Fi blip)
                try (Socket s = new Socket()) {
                    s.connect(new InetSocketAddress(host, port), 4000);
                    s.setSoTimeout(8000);
                    OutputStream o = s.getOutputStream();
                    o.write(Base64.decode(data, Base64.DEFAULT));
                    o.flush();
                    try { Thread.sleep(150); } catch (InterruptedException ignored) {}
                    call.resolve(new JSObject().put("ok", true));
                    return;
                } catch (Exception e) {
                    last = e;
                    try { Thread.sleep(700); } catch (InterruptedException ignored) {}
                }
            }
            call.reject("Wi-Fi printer " + host + " did not answer. Check it is on and on the same Wi-Fi. (" + (last == null ? "" : last.getMessage()) + ")");
        });
    }

    /** Finds printers on this Wi-Fi: every address on the local /24 that accepts a connection on port 9100. */
    @PluginMethod
    public void scan(PluginCall call) {
        final String ip = localIp();
        if (ip == null) { call.reject("This tablet is not on Wi-Fi."); return; }
        final int port = call.getInt("port", 9100);
        new Thread(() -> {
            String base = ip.substring(0, ip.lastIndexOf('.') + 1);
            ExecutorService pool = Executors.newFixedThreadPool(48);
            List<Future<String>> jobs = new ArrayList<>();
            for (int i = 1; i < 255; i++) {
                final String h = base + i;
                if (h.equals(ip)) continue;
                jobs.add(pool.submit(() -> {
                    try (Socket s = new Socket()) { s.connect(new InetSocketAddress(h, port), 400); return h; } catch (Exception e) { return null; }
                }));
            }
            JSArray found = new JSArray();
            for (Future<String> f : jobs) { try { String h = f.get(3, TimeUnit.SECONDS); if (h != null) found.put(h); } catch (Exception ignored) {} }
            pool.shutdownNow();
            JSObject r = new JSObject(); r.put("printers", found); r.put("ip", ip);
            call.resolve(r);
        }).start();
    }

    private String localIp() {
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                String name = n.getName();
                if (!(name.startsWith("wlan") || name.startsWith("eth") || name.startsWith("ap"))) continue;
                for (InetAddress a : Collections.list(n.getInetAddresses())) if (a instanceof Inet4Address && !a.isLoopbackAddress()) return a.getHostAddress();
            }
        } catch (Exception ignored) {}
        return null;
    }

    /* ---------- Paired Bluetooth (classic) ---------- */
    private boolean btAllowed() {
        if (Build.VERSION.SDK_INT >= 31) return getPermissionState("bt") == PermissionState.GRANTED;
        return true;
    }

    @PluginMethod
    public void paired(PluginCall call) {
        if (!btAllowed()) { requestPermissionForAlias("bt", call, "afterBtPermission"); return; }
        listPaired(call);
    }

    @PermissionCallback
    private void afterBtPermission(PluginCall call) {
        if (!btAllowed()) { call.reject("Allow Nearby devices for Camus POS to use Bluetooth printers."); return; }
        if ("paired".equals(call.getMethodName())) listPaired(call); else btPrint(call);
    }

    @SuppressWarnings("MissingPermission")
    private void listPaired(PluginCall call) {
        BluetoothAdapter a = BluetoothAdapter.getDefaultAdapter();
        if (a == null) { call.reject("This tablet has no Bluetooth."); return; }
        if (!a.isEnabled()) { call.reject("Turn on Bluetooth on this tablet."); return; }
        JSArray list = new JSArray();
        Set<BluetoothDevice> set = a.getBondedDevices();
        for (BluetoothDevice d : set) { JSObject o = new JSObject(); o.put("name", d.getName()); o.put("address", d.getAddress()); list.put(o); }
        call.resolve(new JSObject().put("devices", list));
    }

    @PluginMethod
    @SuppressWarnings("MissingPermission")
    public void btPrint(PluginCall call) {
        if (!btAllowed()) { requestPermissionForAlias("bt", call, "afterBtPermission"); return; }
        final String addr = call.getString("address", "");
        final String data = call.getString("data", "");
        if (addr.isEmpty()) { call.reject("Pick the Bluetooth printer in Settings."); return; }
        queue("bt:" + addr).submit(() -> {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            Exception last = null;
            for (int attempt = 0; attempt < 3; attempt++) {     // reuse the open link; reopen it if the printer slept
                try {
                    BluetoothSocket s = btSocket(addr, attempt > 0);
                    OutputStream o = s.getOutputStream();
                    for (int i = 0; i < bytes.length; i += 512) { o.write(bytes, i, Math.min(512, bytes.length - i)); o.flush(); try { Thread.sleep(8); } catch (InterruptedException ignored) {} }
                    call.resolve(new JSObject().put("ok", true));
                    return;
                } catch (Exception e) {
                    last = e; closeBt(addr);
                    try { Thread.sleep(600 + attempt * 600); } catch (InterruptedException ignored) {}
                }
            }
            call.reject("Bluetooth printer did not answer. Switch it off and on. (" + (last == null ? "" : last.getMessage()) + ")");
        });
    }

    @SuppressWarnings("MissingPermission")
    private synchronized BluetoothSocket btSocket(String addr, boolean fresh) throws Exception {
        BluetoothSocket s = btSockets.get(addr);
        if (s != null && s.isConnected() && !fresh) return s;
        closeBt(addr);
        BluetoothAdapter a = BluetoothAdapter.getDefaultAdapter();
        if (a == null || !a.isEnabled()) throw new Exception("Bluetooth is off");
        try { a.cancelDiscovery(); } catch (SecurityException ignored) {}   // Android 12+: needs SCAN permission, not required to print
        BluetoothDevice d = a.getRemoteDevice(addr);
        try { s = d.createRfcommSocketToServiceRecord(SPP); s.connect(); }
        catch (Exception e) {      // some cheap printers only answer the insecure channel
            try { s = d.createInsecureRfcommSocketToServiceRecord(SPP); s.connect(); }
            catch (Exception e2) { s = (BluetoothSocket) d.getClass().getMethod("createRfcommSocket", int.class).invoke(d, 1); s.connect(); }
        }
        btSockets.put(addr, s);
        return s;
    }

    private synchronized void closeBt(String addr) {
        BluetoothSocket s = btSockets.remove(addr);
        if (s != null) try { s.close(); } catch (Exception ignored) {}
    }
}
