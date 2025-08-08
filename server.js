// Deep QuickCheck Server v3.0.0
const express = require('express'); const bodyParser = require('body-parser'); const fetch = require('node-fetch'); require('dotenv').config();
const app = express(); app.use(bodyParser.json({limit:'2mb'}));
const PORT = process.env.PORT || 3000;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const BING_API_KEY = process.env.BING_API_KEY || '';
const BING_ENDPOINT = 'https://api.bing.microsoft.com/v7.0/search';

app.get('/', (req,res)=> res.json({status:'deep-quickcheck', version:'3.0.0', openai: !!OPENAI_API_KEY, bing: !!BING_API_KEY}));

async function callOpenAI(messages, max_tokens=1200, temperature=0.7){
  if(!OPENAI_API_KEY) throw new Error('OPENAI_API_KEY not set');
  const body = {model:'gpt-4o-mini', messages, max_tokens, temperature};
  const resp = await fetch('https://api.openai.com/v1/chat/completions', { method:'POST', headers:{'Authorization': `Bearer ${OPENAI_API_KEY}`, 'Content-Type':'application/json'}, body: JSON.stringify(body) });
  if(!resp.ok){ const t = await resp.text(); throw new Error('OpenAI error: '+t); }
  const j = await resp.json(); return (j.choices && j.choices[0] && (j.choices[0].message?.content || j.choices[0].text)) || '';
}

async function deepPlagiarismScan(text){
  if(!BING_API_KEY) return {score:0,matches:[],note:'BING_API_KEY not configured — set BING_API_KEY for deep scan.'};
  const clean = text.replace(/\s+/g,' ').trim();
  const words = clean.split(' ');
  const n = Math.max(10, Math.min(30, Math.floor(words.length/6)));
  const shingles = new Set();
  for(let i=0;i+ n <= words.length;i+=Math.max(1, Math.floor(n/2))){
    shingles.add(words.slice(i,i+n).join(' '));
  }
  const hits = {};
  for(const s of Array.from(shingles).slice(0,60)){
    try{
      const q = encodeURIComponent('"' + s.replace(/"/g,'') + '"');
      const resp = await fetch(`${BING_ENDPOINT}?q=${q}&count=5`, { headers: { 'Ocp-Apim-Subscription-Key': BING_API_KEY } });
      if(!resp.ok) continue;
      const j = await resp.json();
      const web = j.webPages && j.webPages.value ? j.webPages.value : [];
      for(const w of web){
        const url = w.url; const snippet = w.snippet || '';
        const key = url;
        if(!hits[key]) hits[key] = {url, snippets: [], count:0};
        hits[key].snippets.push({shingle: s, snippet}); hits[key].count++;
      }
    }catch(e){ }
  }
  const matches = Object.values(hits).map(h=>({url:h.url, similarity: Math.min(100, Math.round((h.count / shingles.size)*100)), snippets: h.snippets})).sort((a,b)=>b.similarity - a.similarity).slice(0,10);
  const score = matches.length ? Math.round(matches[0].similarity) : 0;
  return {score, matches, note:'Deep scan using Bing Web Search (approximate).'};
}

app.post('/check-plagiarism', async (req,res)=>{
  const {text} = req.body; if(!text) return res.status(400).json({error:'no text'});
  try{ const result = await deepPlagiarismScan(text); res.json(result); }catch(e){ res.status(500).json({error: e.message}); }
});

app.post('/humanize', async (req,res)=>{
  const {text} = req.body; if(!text) return res.status(400).json({error:'no text'});
  if(!OPENAI_API_KEY) return res.json({result: text.split(/(?<=[.!?])\s+/).reverse().join(' '), note:'Fallback used. Set OPENAI_API_KEY for LLM humanize.'});
  const system = "You are an expert editor. Rewrite the user's text to sound naturally human, preserving meaning, not adding facts.";
  const user = `Rewrite the following text to be more human-like:\n\n"""${text}"""`;
  try{ const out = await callOpenAI([{role:'system',content:system},{role:'user',content:user}], 1600, 0.7); res.json({result: out}); }catch(e){ res.status(500).json({error: e.message}); }
});

app.post('/detect-ai', async (req,res)=>{
  const {text} = req.body; if(!text) return res.status(400).json({error:'no text'});
  const words = text.replace(/\s+/g,' ').split(' '); const types = new Set(words.map(w=>w.replace(/[^a-zA-Z]/g,'').toLowerCase()).filter(Boolean));
  const ttr = (types.size / Math.max(1, words.length)); const sentences = text.split(/[.!?]\s+/).filter(Boolean); const avgSentLen = words.length / Math.max(1, sentences.length);
  let heuristic = Math.round((0.45 - ttr)*100 + Math.max(0,18-avgSentLen)); heuristic = Math.max(0, Math.min(100, heuristic));
  if(!OPENAI_API_KEY) return res.json({ai_score: heuristic, method:'heuristic', explanation:'No OpenAI key configured — returning heuristic score.'});
  try{
    const system = "You are an assistant that estimates whether text is AI-written. Return JSON: {\"ai_likelihood\": number, \"explanation\": string }";
    const user = `Provide a JSON object with fields: { "ai_likelihood": <number 0-100>, "explanation": <short text> } for the following text:\n\n"""${text}"""`;
    const out = await callOpenAI([{role:'system',content:system},{role:'user',content:user}], 600, 0.0);
    let parsed=null; try{ const m = out.match(/\{[\s\S]*\}/); parsed = m ? JSON.parse(m[0]) : null; }catch(e){ parsed=null; }
    const ai_score = parsed && parsed.ai_likelihood ? parsed.ai_likelihood : heuristic;
    const explanation = parsed && parsed.explanation ? parsed.explanation : out;
    res.json({ai_score, method: OPENAI_API_KEY ? 'llm+heuristic' : 'heuristic', explanation});
  }catch(e){ res.json({ai_score: heuristic, method:'heuristic', explanation:'LLM call failed: '+e.message}); }
});

app.listen(PORT, ()=> console.log(`Deep QuickCheck listening on ${PORT}`));
