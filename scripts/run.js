// مشغّل يزيل ELECTRON_RUN_AS_NODE (يضبطه VS Code في الطرفية فيمنع Electron من فتح النوافذ)
const { spawn } = require('child_process')
const path = require('path')
delete process.env.ELECTRON_RUN_AS_NODE
const [cmd, ...args] = process.argv.slice(2)
const bin = path.join(__dirname, '..', 'node_modules', '.bin', process.platform === 'win32' ? `${cmd}.cmd` : cmd)
const child = spawn(bin, args, { stdio: 'inherit', env: process.env, shell: process.platform === 'win32' })
child.on('exit', (code) => process.exit(code ?? 0))
