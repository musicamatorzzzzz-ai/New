import Joi from 'joi';

const schema = Joi.object({
  from: Joi.string().uppercase().trim().valid('USDC','WMATIC').default('USDC'),
  to: Joi.string().uppercase().trim().valid('USDC','WMATIC').default('WMATIC'),
  amount: Joi.number().positive().precision(18).default(100),
  slippage: Joi.number().min(0).max(0.5).default(0.005),
  interval: Joi.number().integer().min(3).default(7),
});

export function validateQuoteQuery(req, res, next){
  const q = {
    from: req.query.from,
    to: req.query.to,
    amount: req.query.amount === undefined ? undefined : Number(req.query.amount),
    slippage: req.query.slippage === undefined ? undefined : Number(req.query.slippage),
    interval: req.query.interval === undefined ? undefined : Number(req.query.interval),
  };
  const { error, value } = schema.validate(q, { convert: true });
  if (error) return res.status(400).json({ error: error.details.map(d=>d.message).join(', ') });
  req.validatedQuery = value;
  next();
}
