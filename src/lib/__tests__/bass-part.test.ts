import { describe, expect, it } from "vitest";
import { ScoreSchema } from "@/lib/schema";
import { alignmentFingerprint, bassReferenceJpeg, metadataReview, parseBassPack, sectionReview, suggestedLinks } from "@/lib/bass-part";
const score = ScoreSchema.parse({id:"source",title:"Synthetic", tempo:120, timeSignature:"4/4", keySignature:"C", sections:[
  { id:"a",label:"Verse 1",lines:[{chords:"C G",lyrics:""}] },
  { id:"b",label:"Chorus",lines:[{chords:"| Am | F",lyrics:""}] },
  { id:"c",label:"Chorus",lines:[{chords:"| Am | F",lyrics:""}] },
]});
const pack = parseBassPack(JSON.stringify({format:"charts-bass-reference-v1",title:"Synthetic",references:[{id:"ref",title:"Synthetic",aliases:["Other title"],key:"C",meter:"4/4",tempo:59,beatUnit:"quarter",sourceName:"fixture.pdf",pageJpeg:"data:image/jpeg;base64,/9j/AA==",formComplete:true,sections:[{label:"V1",chordLabels:["C","G"]},{label:"C1",chordLabels:["Am","F"]},{label:"C2",cue:"Bass enters",cueType:"bass",chordLabels:["Ab"]}]}]}));
const ref=pack.references[0];
describe("bass reference compare",()=>{
  it("proposes only unique saved song IDs; does not resolve duplicates",()=>{
    expect(suggestedLinks(pack,[{id:"one",title:"Other title",score}])).toEqual([{songId:"one",refId:"ref",alignment:alignmentFingerprint(score)}]);
    expect(suggestedLinks(pack,[{id:"one",title:"Synthetic",score},{id:"two",title:"Synthetic (recovered)",score}])).toEqual([]);
  });
  it("validates persisted source image bytes as JPEG, never as HTML/URLs",()=>{
    expect(bassReferenceJpeg("data:image/jpeg;base64,/9j/2Q==").type).toBe("image/jpeg");
    expect(()=>bassReferenceJpeg("javascript:alert(1)")).toThrow();
    expect(()=>bassReferenceJpeg("data:image/jpeg;base64,/9j/AA==")).toThrow();
  });
  it("rejects duplicate IDs and unsafe reference content",()=>{
    expect(()=>parseBassPack(JSON.stringify({...pack,references:[ref,ref]}))).toThrow();
    expect(()=>parseBassPack(JSON.stringify({...pack,references:[{...ref,pageJpeg:"data:image/svg+xml;base64,AAAA"}]}))).toThrow();
  });
  it("labels near half/double values as counting candidates, not exact agreement or error",()=>{
    expect(metadataReview(score,ref).find(x=>x.field==="Tempo")?.level).toBe("counting");
    expect(metadataReview(score,{...ref,tempo:93}).find(x=>x.field==="Tempo")?.level).toBe("review");
  });
  it("compares source symbols on the correct occurrence and withholds after an inserted chorus",()=>{
    const start=alignmentFingerprint(score);
    expect(sectionReview(score,ref).rows[2]).toMatchObject({masterId:"c",missingLabels:["Ab"],cue:"Bass enters"});
    const changed={...score,sections:[score.sections[0],{...score.sections[1],id:"new"},...score.sections.slice(1)]};
    expect(alignmentFingerprint(changed)).not.toEqual(start);
    const review=sectionReview(changed,ref,false);
    expect(review.rows[2]).toMatchObject({masterId:null,status:"unmapped",cue:"Bass enters"});
    expect(sectionReview(changed,ref).rows[2].status).toBe("unmapped");
    const edited={...score,sections:score.sections.map(s=>({...s,lines:s.lines.map(l=>({...l,chords:"D"}))}))};
    expect(alignmentFingerprint(edited)).toBe(start);
    expect(sectionReview(edited,ref).rows[0].missingLabels).toEqual(["C","G"]);
  });
});
