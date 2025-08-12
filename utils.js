import { ethers } from 'ethers';

export function toUnits(amount, decimals){
  // returns bigint string -> to be used as params
  return ethers.parseUnits(String(amount), decimals).toString();
}
export function fromUnits(bn, decimals){
  try {
    return Number(ethers.formatUnits(bn, decimals));
  } catch (e){
    // fallback
    return Number(bn) / (10 ** decimals);
  }
}

export function assessRisk(entry, slippage = 0.005){
  const risk = { source: entry.source || 'unknown' };
  if (entry.outAmount !== undefined){
    risk.outAmount = entry.outAmount;
    risk.minReceived = entry.outAmount * (1 - slippage);
  }
  risk.estimatedGas = entry.estimatedGas ?? null;
  if (entry.estimatedGas){
    const g = Number(entry.estimatedGas);
    risk.gasRisk = g > 200000 ? 'high' : g > 80000 ? 'medium' : 'low';
  } else {
    risk.gasRisk = 'unknown';
  }
  if (entry.reserves){
    const rTo = entry.reserves.reserveTo;
    if (typeof rTo === 'number'){
      if (rTo < 100) risk.liquidity = 'low';
      else if (rTo < 1000) risk.liquidity = 'medium';
      else risk.liquidity = 'high';
    } else {
      risk.liquidity = 'unknown';
    }
  } else {
    risk.liquidity = 'unknown';
  }
  return risk;
}
