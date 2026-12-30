'use strict';
const {tokenize} = require('../../../runelle/check');
const {INT32_MIN,INT32_MAX,MAX_FUEL} = require('../../../ir/schema');
const {lowerModule16} = require('../typed-slots');

// Restrict the already validated entry to a witness of one imported call.
// No caller-supplied function number, signature, plan or replacement body.
function select(entry,libs) {
  const plan = lowerModule16(entry,libs);
  const words = tokenize(entry).tokens.map(t=>t.word);
  const [unit,keyword,,dot,name,ret] = words;
  const start = unit==='system' && words[6]==='invoke' ? 7 : 6;
  const {body} = plan.frames[plan.entry];
  const [charge,...steps] = body.steps;
  const call = steps.pop();
  if (!((unit==='program' && keyword==='import') || (unit==='system' && keyword==='access')) ||
      dot!=='.' || ret!=='return' || words[start]!==name || words[start+1]!=='(' ||
      charge.op!=='charge' || call?.op!=='call' || call.out!==body.result ||
      steps.length<1 || steps.length>3 || steps.length!==call.args.length ||
      steps.some((s,i)=>s.op!=='const' || s.out!==call.args[i]))
    throw Error('Expected a single imported scalar call with 1 to 3 constant arguments');
  const params = [...plan.frames[call.callee].params];
  function argumentsFor(values,fuel) {
    if (!Number.isInteger(fuel) || fuel<0 || fuel>MAX_FUEL) throw RangeError('Invalid fuel');
    if (!Array.isArray(values) || values.length!==params.length) throw TypeError('Invalid arity');
    return params.map((type,i)=>{
      const value = Object.getOwnPropertyDescriptor(values,i)?.value;
      if (type==='Bool' && typeof value==='boolean') return Number(value);
      if (type==='Int' && Number.isInteger(value) && value>=INT32_MIN && value<=INT32_MAX)
        return value|0;
      throw TypeError('Expected '+type+' at argument '+i);
    });
  }
  return {plan,fnIndex:call.callee,argumentsFor};
}
module.exports = {select};
