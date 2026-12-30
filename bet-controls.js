'use strict';

// Shared by the offline and online tables. Amounts are totals for this street.
function createBetControls(submit) {
  const byId=id=>document.getElementById(id);
  const input=byId('raiseInput'), confirm=byId('btnRaise'), all=byId('btnAllIn');
  const presets=[10,20,50,100,200,500];
  let current=0, min=10, max=0, allTo=0, active=false, turn=null;

  function refresh() {
    const amount=Number(input.value);
    const valid=active && Number.isInteger(amount) && amount>=min && amount<=max;
    confirm.disabled=!valid;
    input.setAttribute('aria-invalid',String(!valid));
    confirm.textContent=valid ? (current?'加注到 ':'下注 ')+amount :
      (amount>max?'最高 '+max:!Number.isInteger(amount)?'请输入整数':'最低 '+min);
    for (const n of presets) {
      const button=byId('b'+n);
      button.disabled=n<min || n>max;
      button.setAttribute('aria-pressed',String(valid && amount===n));
    }
    all.disabled=allTo<min;
    all.textContent=allTo>max?'封顶':'全下';
    all.title=allTo>max?'本桌最高只能下注到 '+max:'本轮押上全部剩余积分';
    return valid;
  }
  function select(amount) {
    if (!active || amount<min || amount>max) return;
    input.value=amount;
    refresh();
  }
  for (const n of presets) byId('b'+n).addEventListener('click',()=>select(n));
  all.addEventListener('click',()=>select(Math.min(allTo,max)));
  input.addEventListener('input',refresh);
  confirm.addEventListener('click',()=>{
    if(active && refresh())submit({type:'raise',amount:Number(input.value)});
  });
  return {
    show({key,currentBet,minimum,cap,player,locked,initial}) {
      current=currentBet;
      min=current+minimum;
      max=cap>0?cap:1000000000;
      allTo=player.bet+player.stack;
      active=!locked && min<=max;
      byId('raiseRow').style.display=active?'flex':'none';
      confirm.style.display=active?'':'none';
      if(!active){turn=null;return}
      input.min=min;
      input.max=max;
      // Preserve unfinished input during the server's periodic state broadcast.
      if(turn!==key)input.value=Math.min(max,Math.max(min,initial));
      turn=key;
      refresh();
    },
    hide(){
      active=false;
      turn=null;
      byId('raiseRow').style.display='none';
      confirm.style.display='none';
    }
  };
}
