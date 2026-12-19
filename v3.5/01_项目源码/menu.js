'use strict';

// 仅供本机模拟点单。每单一份，价格单位为分，结算时以服务端为准。
const menu = [
  {name:'鱼籽炸酱面', price:2600},
  {name:'招牌热干面', price:1600},
  {name:'红烧牛肉面', price:3200},
  {name:'三鲜汤面', price:2200},
  {name:'香菇素拌面', price:1800},
  {name:'鲜虾馄饨', price:2400}
];
const tastes = ['原味','不辣','微辣','中辣','加辣'];
// 据用户资料[2]的 2024 年历史参考价，仅开售演示使用，不代表现价或份量。
const fishMenu=[{name:'鱼籽炸酱面',price:1800},{name:'财鱼烧梅',price:1200}];
module.exports = {menu,tastes,fishMenu};
