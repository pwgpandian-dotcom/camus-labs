// Laptop printers on Bluetooth / serial COM ports, kept connected.
// One long-running PowerShell per port holds the port open, so prints go out at once
// instead of making a new Bluetooth link for every slip. It reconnects by itself,
// retries a failed print 3 times, and pokes the printer every 40 s so it does not fall asleep.
const { spawn } = require('child_process');

const PS = String.raw`
$ErrorActionPreference = 'Stop'
$name = $args[0]
$script:p = $null
function OpenPort {
  if ($script:p -and $script:p.IsOpen) { return }
  if ($script:p) { try { $script:p.Dispose() } catch {} }
  $script:p = New-Object System.IO.Ports.SerialPort $name, 9600
  $script:p.WriteTimeout = 15000
  $script:p.Open()
}
function DropPort { if ($script:p) { try { $script:p.Close() } catch {}; try { $script:p.Dispose() } catch {} }; $script:p = $null }
$out = [Console]::Out
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  if ($line -eq 'PING') {
    try { OpenPort; $script:p.Write([byte[]]@(0), 0, 1); $out.WriteLine('OK') } catch { DropPort; $out.WriteLine('ERR ' + $_.Exception.Message) }
    $out.Flush(); continue
  }
  $b = [Convert]::FromBase64String($line)
  $ok = $false; $err = ''
  for ($i = 0; $i -lt 3 -and -not $ok; $i++) {
    try { OpenPort; $script:p.Write($b, 0, $b.Length); $ok = $true }
    catch { $err = $_.Exception.Message; DropPort; Start-Sleep -Milliseconds (1200 * ($i + 1)) }
  }
  if ($ok) { $out.WriteLine('OK') } else { $out.WriteLine('ERR ' + $err) }
  $out.Flush()
}
DropPort
`;

const ports = {};
const health = {}; // port -> { ok: last time it answered, err: last error, errAt }

function start(name) {
  const st = { name, proc: null, buf: '', waiting: [], chain: Promise.resolve(), alive: false };
  const run = () => {
    const proc = spawn('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '& {' + PS + '}', name], { windowsHide: true });
    st.proc = proc; st.buf = ''; st.alive = true;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      st.buf += d;
      let i;
      while ((i = st.buf.indexOf('\n')) >= 0) {
        const line = st.buf.slice(0, i).trim(); st.buf = st.buf.slice(i + 1);
        if (!line) continue;
        const w = st.waiting.shift();
        if (w) w(line);
      }
    });
    proc.stderr.on('data', () => {});
    const dead = () => { if (st.proc !== proc) return; st.alive = false; st.proc = null; while (st.waiting.length) st.waiting.shift()('ERR printer helper stopped'); };
    proc.on('exit', dead); proc.on('error', dead);
  };
  st.send = (line, ms) => {
    const job = st.chain.catch(() => {}).then(() => new Promise((resolve) => {
      if (!st.alive || !st.proc) run();
      let done = false;
      const t = setTimeout(() => { if (done) return; done = true; const k = st.proc; st.alive = false; st.proc = null; try { k && k.kill(); } catch (e) {} resolve('ERR timed out'); }, ms);
      st.waiting.push((r) => { if (done) return; done = true; clearTimeout(t); resolve(r); });
      try { st.proc.stdin.write(line + '\n'); } catch (e) { done = true; clearTimeout(t); st.waiting.pop(); resolve('ERR ' + e.message); }
    }));
    st.chain = job;
    return job;
  };
  ports[name] = st;
  return st;
}

function mark(name, r) {
  const h = health[name] || (health[name] = {});
  if (r === 'OK') h.ok = new Date().toISOString(); else { h.err = String(r).replace(/^ERR /, '').slice(0, 120); h.errAt = new Date().toISOString(); }
}

async function write(name, buf) {
  const st = ports[name] || start(name);
  const r = await st.send(Buffer.from(buf).toString('base64'), 60000);
  mark(name, r);
  if (r !== 'OK') throw new Error(name + ' printer not reachable. Is it switched on and near the laptop? (' + r.replace(/^ERR /, '').slice(0, 160) + ')');
}

// Keep each configured printer awake and connected.
function keepAlive(getPorts) {
  setInterval(() => {
    for (const n of getPorts()) {
      if (!/^COM\d{1,3}$/.test(n || '')) continue;
      const st = ports[n] || start(n);
      st.send('PING', 30000).then((r) => mark(n, r)).catch(() => {});
    }
  }, 40000).unref();
}

function status() { return JSON.parse(JSON.stringify(health)); }

module.exports = { write, keepAlive, status };
