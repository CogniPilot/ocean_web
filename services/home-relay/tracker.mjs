import Server from 'bittorrent-tracker/server';

const origins=new Set((process.env.OCEAN_ORIGINS??'').split(',').filter(Boolean));
if(!origins.size)throw Error('Set OCEAN_ORIGINS to the allowed game origins.');
const port=Number(process.env.OCEAN_TRACKER_PORT??8789);
const requests=new WeakMap();
const tracker=new Server({
  http:false,udp:false,stats:false,interval:10000,peersCacheLength:12,peersCacheTtl:60000,
  ws:{
    path:'/tracker',clientTracking:true,maxPayload:65536,
    verifyClient:({origin})=>origins.has(origin)&&tracker.ws.clients.size<96
  },
  filter(hash,params,done){
    const socket=params.socket,now=Date.now();
    const rate=requests.get(socket)??{tokens:10,last:now};
    rate.tokens=Math.min(10,rate.tokens+(now-rate.last)/1000);rate.last=now;
    requests.set(socket,rate);
    if(rate.tokens<1)return done(Error('Signaling request limit'));
    rate.tokens--;
    if(params.offers?.length>3)return done(Error('Too many offers'));
    if(!Object.hasOwn(tracker.torrents,hash)){
      const swarms=Object.keys(tracker.torrents);
      for(const key of swarms){
        const swarm=tracker.torrents[key];
        if(swarm.complete+swarm.incomplete===0)delete tracker.torrents[key];
      }
      if(Object.keys(tracker.torrents).length>=128)return done(Error('Tracker room limit'));
    }
    done(null);
  }
});
tracker.listen(port,'127.0.0.1',()=>console.log('WebTorrent signaling listening on 127.0.0.1:'+port));
