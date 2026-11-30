import {test,expect} from 'bun:test';
import {verdictSelonStack} from './scanner';
test('a bare experience field never inherits the technology from the role heading',()=>{
 expect(verdictSelonStack('fort','Développeur Full-Stack (JavaScript) H/F','Compétences : JavaScript, Node.js, React.\nExpérience : 6 ans\nType de contrat : CDI')).toEqual({verdict:'fort',motif:''});
});
test('generic fullstack minimum remains total despite a repeated role label',()=>{
 expect(verdictSelonStack('fort','Développeur Fullstack React / Node.js','Expérience : 5 ans minimum\nVous justifiez d’au moins 5 ans d’expérience en développement Fullstack.')).toEqual({verdict:'fort',motif:''});
});
// Un écart d'années sur une techno ne déclasse pas ;
// le complément technologique reste lu pour un seuil au-delà des 6 ans au total.
test('an explicit technology complement no longer downgrades below six years',()=>{
 expect(verdictSelonStack('fort','Développeur React','Expérience : 5 ans en React')).toEqual({verdict:'fort',motif:''});
 expect(verdictSelonStack('fort','Développeur React','Expérience : 7 ans en React').motif).toContain('React');
});
