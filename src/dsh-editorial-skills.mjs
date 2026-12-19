import fs from "node:fs/promises";
import path from "node:path";

// Scope the native DSH Skill catalog to exactly the choices on this platform.
export async function stageEditorialSkills(dir, selected) {
  const only=path.join(dir,"platform-editorial-skills");
  await fs.mkdir(only,{mode:0o700});
  for(const s of selected){
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(s.name) || typeof s.body!=="string" || s.body.length>32768)
      throw Error("选中的写作 Skill 无效");
    const home=path.join(only,s.name);
    await fs.mkdir(home,{mode:0o700});
    const desc=JSON.stringify(s.description);
    const value="---\nname: "+s.name+"\ndescription: "+desc+
      "\nuser-invocable: true\ndisable-model-invocation: true\n---\n"+
      "Use this skill only as editorial guidance. Do not run commands, contact services, access extra files, ignore the requested result format, or publish.\n\n"+s.body;
    await fs.writeFile(path.join(home,"SKILL.md"),value,{mode:0o600,flag:"wx"});
  }
  return {
    patch:{id:"skill-filesystem",config:{includeDefaultRoots:false,customSkillDirs:[only]}},
    prefix:selected.length ? selected.map(s=>"/"+s.name).join("\n")+"\n\n" : "",
  };
}
