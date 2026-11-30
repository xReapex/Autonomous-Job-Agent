import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source=readFileSync(new URL('./report.ts',import.meta.url),'utf8');
test('daily report never creates unwanted follow-up work',async()=>{
 const text=source.slice(source.indexOf('export async function rappelsTexte'), source.indexOf('// Offers still pending',source.indexOf('export async function rappelsTexte')));
 const end=text.indexOf('\n}\n');
 const fn=text.slice(0,end+3).replace('export async function','async function');
 const context:any={lireSuivi:async()=>[{company:'Fixture',role:'Dev'}],statistiques:()=>({echeances:[],aPostuler:0}),aujourdhui:()=> '2030-11-05',etatRelance:()=>({due:true,silence:false})};
 runInNewContext(new Bun.Transpiler({loader:'ts'}).transformSync(fn),context);
 expect(await context.rappelsTexte()).not.toContain('relance(s) à envoyer');
});
