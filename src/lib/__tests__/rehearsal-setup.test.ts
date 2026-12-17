import {expect,it,vi} from "vitest";
import {discoverRehearsalInputs,rehearsalAudioConstraints} from "../rehearsal-input";
import {rehearsalPlans} from "../rehearsal-plan";
import type {Score} from "../schema";

it("snapshots readable order, including unlinked titles in setlist charts, without inventing played evidence",()=>{
  const score={id:"reference",title:"Practice setlist",sections:[{label:"Set 1",lines:[
    {lyrics:"1. Second - electric"},{lyrics:"2. First"},{lyrics:"3. Not in Charts"},
  ]}]} as Score;
  const bank=[{id:"ref",title:score.title,score,savedAt:1},
    {id:"first",title:"First",score:{...score,title:"First"},savedAt:1}];
  const lists=[{id:"local",name:"Native order",songIds:["unreadable","first"],createdAt:1,updatedAt:1}];
  expect(rehearsalPlans(bank,lists)).toEqual([
    {key:"chart:ref",plan:{title:"Practice setlist",songs:["Second","First","Not in Charts"]}},
    {key:"device:local",plan:{title:"Native order",songs:["First"]}},
  ]);
});

it("stops the temporary permission stream and requests a selected device exactly",async()=>{
  const stop=vi.fn();
  const media={
    getUserMedia:vi.fn().mockResolvedValue({getTracks:()=>[{stop}]}),
    enumerateDevices:vi.fn().mockResolvedValue([
      {kind:"audioinput",deviceId:"default",label:"Default"},
      {kind:"audioinput",deviceId:"mic-1",label:"USB mic"},
      {kind:"audioinput",deviceId:"mic-1",label:"Duplicate"},
      {kind:"audioinput",deviceId:"mic-2",label:""},
      {kind:"audiooutput",deviceId:"not-input",label:"Speaker"},
    ]),
  };
  expect(await discoverRehearsalInputs(media)).toEqual([{id:"mic-1",label:"USB mic"},{id:"mic-2",label:"Microphone 2"}]);
  expect(media.getUserMedia).toHaveBeenCalledExactlyOnceWith({audio:true});
  expect(stop).toHaveBeenCalledOnce();
  expect(rehearsalAudioConstraints("mic-1").audio).toMatchObject({deviceId:{exact:"mic-1"}});
  expect(rehearsalAudioConstraints("").audio).not.toHaveProperty("deviceId");
  media.enumerateDevices.mockRejectedValueOnce(new Error("cannot enumerate"));
  await expect(discoverRehearsalInputs(media)).rejects.toThrow("cannot enumerate");
  expect(stop).toHaveBeenCalledTimes(2);
});
