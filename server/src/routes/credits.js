import { Router } from 'express'
import { CreditRequest, Transaction } from '../models.js'
import { requireOrg } from '../auth.js'
import { getSettings } from '../services.js'
import { httpError, intIn, str } from '../util.js'

const r = Router()
r.use(requireOrg)

r.get('/', async (req, res) => {
  const [s, transactions, pending] = await Promise.all([
    getSettings(),
    Transaction.find({ org: req.user._id }).sort({ createdAt: -1 }).limit(50).lean(),
    CreditRequest.countDocuments({ org: req.user._id, status: 'pending' }),
  ])
  res.json({
    balance: req.user.credits,
    unlimited: !!req.user.unlimitedCredits,
    costs: { video: s.creditCostVideo },
    pendingRequests: pending,
    transactions,
  })
})

r.get('/requests', async (req, res) => {
  const requests = await CreditRequest.find({ org: req.user._id }).sort({ createdAt: -1 }).limit(50).lean()
  res.json({ requests })
})

r.post('/requests', async (req, res) => {
  const amount = intIn(req.body?.amount, 1, 100000, 'Amount')
  const note = str(req.body?.note, 300)
  const pending = await CreditRequest.countDocuments({ org: req.user._id, status: 'pending' })
  if (pending >= 3) throw httpError(400, 'You already have 3 requests waiting. Please wait for the admin to review them.')
  const request = await CreditRequest.create({ org: req.user._id, amount, note })
  res.status(201).json({ request })
})

r.delete('/requests/:id', async (req, res) => {
  const out = await CreditRequest.deleteOne({ _id: req.params.id, org: req.user._id, status: 'pending' }).catch(() => ({ deletedCount: 0 }))
  if (!out.deletedCount) throw httpError(404, 'Pending request not found')
  res.json({ ok: true })
})

export default r
