export type ClubLink = {slug:string;name:string;is_active:boolean};
export type ClubRole = {role:string;clubs:ClubLink|null};
export type LoginDestination = {href:string;club:string;label:string};

export function socialStudioDestination(slug: string | null, platformAdmin: boolean, destinations: LoginDestination[]) {
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  const clubPath = `/clubs/${slug}`;
  const allowed = platformAdmin || destinations.some(destination => destination.href === `${clubPath}/admin`);
  return {href: `${clubPath}/social`, allowed};
}

// Navigation hints only: each destination still enforces its own permissions.
export function loginDestinations(platformAdmin:boolean,memberships:ClubRole[],roster:ClubRole[]):LoginDestination[] {
  const links=new Map<string,LoginDestination>();
  if(platformAdmin)links.set('/platform',{href:'/platform',club:'Rallora',label:'Platform dashboard'});
  const add=(row:ClubRole,suffix:string,label:string)=>{
    if(!row.clubs?.is_active||!row.clubs.slug)return;
    const href=`/clubs/${encodeURIComponent(row.clubs.slug)}${suffix}`;
    links.set(href,{href,club:row.clubs.name,label});
  };
  for(const row of memberships)if(['owner','admin','organiser'].includes(row.role))add(row,'/admin','Club dashboard');
  for(const row of roster)if(['captain','player'].includes(row.role))add(row,'/captain','Match centre');
  return [...links.values()];
}
