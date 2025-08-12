import axios from 'axios';
import { ethers } from 'ethers';
import { toUnits, fromUnits, assessRisk } from '../utils.js';
import { logger } from '../logger.js';

const POLYGON_RPC = process.env.POLYGON_RPC || 'https://polygon-rpc.com';
const provider = new ethers.JsonRpcProvider(POLYGON_RPC);

// token map (expand as needed)
export const TOKENS = {
  USDC: { symbol: 'USDC', address: '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', decimals: 6 },
  WMATIC: { symbol: 'WMATIC', address: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', decimals: 18 }
};

// small axios instance with default timeout
const axiosInst = axios.create({ timeout: 7000 });

async function quote1inch(fromToken, toToken, amount){
  const url = 'https://api.1inch.io/v5.0/137/quote';
  try {
    const res = await axiosInst.get(url, {
      params: {
        fromTokenAddress: fromToken.address,
        toTokenAddress: toToken.address,
        amount: toUnits(amount, fromToken.decimals)
      }
    });
    const data = res.data;
    return {
      source: '1inch',
      raw: { from: data.fromToken?.symbol, to: data.toToken?.symbol, txEstimatedGas: data.estimatedGas ?? null },
      outAmount: Number(data.toTokenAmount) / (10 ** toToken.decimals),
      estimatedGas: data.estimatedGas ?? null,
    };
  } catch (e){
    logger.warn('1inch quote failed', { message: e?.message, code: e?.code });
    return { source: '1inch', error: e.response?.data ?? e.message ?? String(e) };
  }
}

async function quote0x(fromToken, toToken, amount){
  const url = 'https://api.0x.org/swap/v1/quote';
  try {
    const res = await axiosInst.get(url, {
      params: {
        buyToken: toToken.address,
        sellToken: fromToken.address,
        sellAmount: toUnits(amount, fromToken.decimals)
      }
    });
    const data = res.data;
    return {
      source: '0x',
      raw: { price: data.price ?? undefined, gas: data.estimatedGas ?? null },
      outAmount: Number(data.buyAmount) / (10 ** toToken.decimals),
      estimatedGas: data.estimatedGas ?? null,
    };
  } catch (e){
    logger.warn('0x quote failed', { message: e?.message });
    return { source: '0x', error: e.response?.data ?? e.message ?? String(e) };
  }
}

async function quoteOdos(fromToken, toToken, amount){
  const url = 'https://api.odos.xyz/sor/assemble';
  try {
    const res = await axiosInst.post(url, {
      chain: 'polygon',
      fromToken: fromToken.address,
      toToken: toToken.address,
      amount: toUnits(amount, fromToken.decimals)
    });
    const d = res.data;
    return {
      source: 'Odos',
      raw: { routeCount: Array.isArray(d.route) ? d.route.length : undefined },
      outAmount: d?.outputAmount ? Number(d.outputAmount) / (10 ** toToken.decimals) : undefined,
      estimatedGas: d?.estimatedGas ?? null,
    };
  } catch (e){
    logger.warn('Odos quote failed', { message: e?.message });
    return { source: 'Odos', error: e.response?.data ?? e.message ?? String(e) };
  }
}

const QUOTER_ADDRESS_POLYGON = '0x5e55c9E631FaE526CD4b0526c4818d6e0A9Ef0E3';
const QUOTER_ABI = ['function quoteExactInputSingle(address,address,uint24,uint256,uint160) external returns (uint256)'];

async function quoteUniswapQuoter(fromToken, toToken, amount, fee = 3000){
  try {
    const contract = new ethers.Contract(QUOTER_ADDRESS_POLYGON, QUOTER_ABI, provider);
    const amountIn = toUnits(amount, fromToken.decimals);
    let out;
    try {
      out = await contract.callStatic.quoteExactInputSingle(fromToken.address, toToken.address, fee, amountIn, 0);
    } catch (inner){
      out = await contract.quoteExactInputSingle(fromToken.address, toToken.address, fee, amountIn, 0);
    }
    const outAmount = Number(out) / (10 ** toToken.decimals);
    return { source: 'UniswapV3-Quoter', raw: { fee }, outAmount, estimatedGas: null };
  } catch (e){
    logger.warn('Uniswap quoter failed', { message: e?.message });
    return { source: 'UniswapV3-Quoter', error: e?.message ?? String(e) };
  }
}

const SUSHI_ROUTER = '0x1b02dA8Cb0d097eB8D57A175b88c7D8b47997506';
const SUSHI_FACTORY = '0xc35DADB65012eC5796536bd9864eD8773aBc74C4';
const ROUTER_ABI = ['function getAmountsOut(uint amountIn, address[] memory path) view returns (uint[] memory amounts)'];
const FACTORY_ABI = ['function getPair(address tokenA, address tokenB) view returns (address pair)'];
const PAIR_ABI = [
  'function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)',
  'function token0() view returns (address)',
  'function token1() view returns (address)'
];

async function quoteSushi(fromToken, toToken, amount){
  try {
    const router = new ethers.Contract(SUSHI_ROUTER, ROUTER_ABI, provider);
    const amounts = await router.getAmountsOut(toUnits(amount, fromToken.decimals), [fromToken.address, toToken.address]);
    const out = amounts[amounts.length - 1];
    const factory = new ethers.Contract(SUSHI_FACTORY, FACTORY_ABI, provider);
    const pairAddress = await factory.getPair(fromToken.address, toToken.address);
    let reservesInfo = null;
    if (pairAddress && pairAddress !== ethers.ZeroAddress){
      try {
        const pair = new ethers.Contract(pairAddress, PAIR_ABI, provider);
        const token0 = await pair.token0();
        const r = await pair.getReserves();
        // Determine ordering
        let reserveFrom, reserveTo;
        if (token0.toLowerCase() === fromToken.address.toLowerCase()){
          reserveFrom = Number(ethers.formatUnits(r[0], fromToken.decimals));
          reserveTo = Number(ethers.formatUnits(r[1], toToken.decimals));
        } else {
          reserveFrom = Number(ethers.formatUnits(r[1], fromToken.decimals));
          reserveTo = Number(ethers.formatUnits(r[0], toToken.decimals));
        }
        reservesInfo = { pair: pairAddress, reserveFrom, reserveTo };
      } catch (e){
        reservesInfo = { error: 'failed to read pair reserves: ' + (e?.message ?? String(e)) };
      }
    } else {
      reservesInfo = { pair: null };
    }

    return {
      source: 'Sushi',
      raw: { amounts: amounts.map(a=>a.toString()) },
      outAmount: Number(out) / (10 ** toToken.decimals),
      reserves: reservesInfo,
      estimatedGas: null,
    };
  } catch (e){
    logger.warn('Sushi quote failed', { message: e?.message });
    return { source: 'Sushi', error: e.response?.data ?? e.message ?? String(e) };
  }
}

function assessAll(r, slippage){
  if (r.error) return r;
  const risk = assessRisk(r, slippage);
  return { ...r, risk };
}

export async function aggregateQuote(fromToken, toToken, amount, slippage = 0.005){
  const calls = [
    quote1inch(fromToken, toToken, amount),
    quote0x(fromToken, toToken, amount),
    quoteOdos(fromToken, toToken, amount),
    quoteUniswapQuoter(fromToken, toToken, amount),
    quoteSushi(fromToken, toToken, amount)
  ];
  const results = await Promise.allSettled(calls);
  const normalized = results.map(r => r.status === 'fulfilled' ? assessAll(r.value, slippage) : { source: 'internal', error: String(r.reason) });

  const candidates = normalized.filter(x => !x.error && x.outAmount !== undefined);
  const best = candidates.length ? candidates.reduce((a,b)=> b.outAmount > a.outAmount ? b : a) : null;
  return {
    timestamp: Date.now(),
    from: fromToken.symbol,
    to: toToken.symbol,
    amount,
    slippage,
    best: best ? { source: best.source, outAmount: best.outAmount, minReceived: best.risk?.minReceived } : null,
    quotes: normalized
  };
}

// Public handler used by server
export async function quoteHandler(fromSym, toSym, amount, slippage = 0.005){
  const fromToken = TOKENS[fromSym];
  const toToken = TOKENS[toSym];
  if (!fromToken || !toToken) throw new Error('unknown token');
  return await aggregateQuote(fromToken, toToken, amount, slippage);
}

// SSE stream handler
export async function streamHandler(req, res){
  const { from, to, amount, interval, slippage } = req.validatedQuery;
  const fromToken = TOKENS[from];
  const toToken = TOKENS[to];
  if (!fromToken || !toToken) return res.status(400).json({ error: 'unknown token' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  let stopped = false;
  req.on('close', () => { stopped = true; });

  async function sendSnapshot(){
    if (stopped) return;
    try {
      const snap = await aggregateQuote(fromToken, toToken, amount, slippage);
      res.write(`data: ${JSON.stringify(snap)}\\n\\n`);
    } catch (e) {
      res.write(`event: error\\ndata: ${JSON.stringify({ error: e.message ?? String(e) })}\\n\\n`);
    }
  }

  await sendSnapshot();
  const t = setInterval(async () => {
    if (stopped) { clearInterval(t); return; }
    await sendSnapshot();
  }, Math.max(3, interval) * 1000);
}
