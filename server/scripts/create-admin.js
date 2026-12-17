// Creates (or resets) a super admin.
//   npm run create-admin -- --email you@company.com --name "Your Name"
// The password is asked for interactively (never pass it on the command line: it stays in shell history).
import readline from 'node:readline'
import mongoose from 'mongoose'
import { assertConfig, config } from '../src/config.js'
import { User } from '../src/models.js'
import { hashPassword, validatePassword } from '../src/auth.js'

const arg = name => {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 ? process.argv[i + 1] : undefined
}

function askHidden(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s) }
    rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer) })
  })
}

assertConfig()
const email = String(arg('email') || '').toLowerCase().trim()
const name = String(arg('name') || 'Super Admin').trim()
if (!email) { console.error('Usage: npm run create-admin -- --email you@company.com --name "Your Name"'); process.exit(1) }

const password = process.env.ADMIN_PASSWORD || await askHidden('New admin password (8+ chars, letters and numbers): ')
try { validatePassword(password) } catch (e) { console.error(e.message); process.exit(1) }

await mongoose.connect(config.mongoUri)
const passwordHash = await hashPassword(password)
const existing = await User.findOne({ email })
if (existing) {
  existing.role = 'super_admin'
  existing.status = 'active'
  existing.passwordHash = passwordHash
  existing.tokenVersion = (existing.tokenVersion || 0) + 1
  await existing.save()
  console.log(`Updated ${email}: now super admin with the new password.`)
} else {
  await User.create({ name, email, role: 'super_admin', passwordHash })
  console.log(`Created super admin ${email}.`)
}
await mongoose.disconnect()
