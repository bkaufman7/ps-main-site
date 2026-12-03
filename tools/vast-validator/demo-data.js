// Demo for the VAST Tag Validator: a made-up CM360-style tag sheet and canned VAST responses.
// All hosts are example.com addresses; nothing is requested when the demo runs.

const AD = 'https://ads.example.com/vast/';
const T = 'https://track.example.com/';
const M = 'https://media.example.com/demo/';

// Rows as SheetJS returns them (array of arrays), including CM360's contract block above the header row.
export const DEMO_ROWS = [
  ['CONTRACT INFORMATION'],
  ['Advertiser Name', '', 'Demo Advertiser'],
  ['Campaign Name', '', 'Demo_CTV_Q4_Campaign'],
  [],
  ['Advertiser ID', 'Campaign ID', 'Placement ID', 'Placement External ID', 'Site', 'Placement Name', 'Placement Compatibility', 'Dimensions', 'Start Date', 'End Date', 'Ad ID', 'Ad Name', 'VAST 2.0 Pre-fetch Tag', 'VAST 4.0 Pre-fetch Tag'],
  ['1000', '2000', '5000001', 'EXT-1', 'Hulu', 'DEMO_Hulu_Brand_CTV_:30_2026-12-01_2027-01-05', 'In-stream video', '0x0', 46357, 46392, '900001', 'Brand :30', AD + 'v2/p1?ord=[timestamp]', AD + 'v4/p1?ord=[timestamp]&gdpr=${GDPR}'],
  ['1000', '2000', '5000002', 'EXT-2', 'Full-episode player', 'DEMO_FEP_Interactive_CTV_:15_2026-12-01_2027-01-05', 'In-stream video', '0x0', 46357, 46392, '900002', 'Interactive :15', AD + 'v2/p2?ord=[timestamp]', AD + 'v4/p2?ord=[timestamp]'],
  ['1000', '2000', '5000003', 'EXT-3', 'Roku', 'DEMO_Roku_LowRes_CTV_:30_2026-12-01_2027-01-05', 'In-stream video', '0x0', 46357, 46392, '900003', 'Cutdown :30', AD + 'v2/p3?ord=[timestamp]', AD + 'v4/p3?ord=[timestamp]'],
  ['1000', '2000', '5000004', 'EXT-4', 'Pluto', 'DEMO_Pluto_Empty_CTV_:15_2026-10-01_2026-10-31', 'In-stream video', '0x0', 46296, 46326, '900004', 'Fall :15', AD + 'v2/p4?ord=[timestamp]', AD + 'v4/p4?ord=[timestamp]'],
  ['1000', '2000', '5000005', 'EXT-5', 'Samsung', 'DEMO_Samsung_CTV_:30_2026-12-01_2027-01-05', 'In-stream video', '0x0', 46357, 46392, '900005', 'Brand :30', AD + 'v2/p5?ord=[timestamp]', 'https://blocked.example.com/vast/p5?ord=[timestamp]'],
  ['1000', '2000', '5000006', 'EXT-6', 'Roku', 'DEMO_Roku_LowRes_CTV_Retargeting_:30_2026-12-01_2027-01-05', 'In-stream video', '0x0', 46357, 46392, '900003', 'Cutdown :30', AD + 'v2/p3?ord=[timestamp]', AD + 'v4/p3?ord=[timestamp]'],
  ['1000', '2000', '5000007', 'EXT-7', 'Vizio', 'DEMO_Vizio_CTV_:30_2026-12-01_2027-01-05', 'In-stream video', '0x0', 46357, 46392, '', '', '', ''],
];

const tracking = (id, events = ['start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete'], proto = 'https') =>
  events.map(e => `<Tracking event="${e}"><![CDATA[${proto}://track.example.com/${id}/${e}]]></Tracking>`).join('');

const wrapper = (id, next) => `<?xml version="1.0" encoding="UTF-8"?>
<VAST version="4.2"><Ad id="${id}"><Wrapper>
  <AdSystem>Demo Ad Server</AdSystem>
  <VASTAdTagURI><![CDATA[${next}]]></VASTAdTagURI>
  <Error><![CDATA[${T}err?code=[ERRORCODE]]]></Error>
  <Impression><![CDATA[${T}${id}/imp-wrapper]]></Impression>
  <Creatives><Creative><Linear><TrackingEvents>${tracking(id + '-w', ['start', 'complete'])}</TrackingEvents></Linear></Creative></Creatives>
</Wrapper></Ad></VAST>`;

const inline = ({ id, dur, media, mezz = '', interactive = '', events, trackProto = 'https', click = 'https://www.example.com/landing' }) => `<?xml version="1.0" encoding="UTF-8"?>
<VAST version="4.2"><Ad id="${id}"><InLine>
  <AdSystem version="1.0">Demo Creative Server</AdSystem>
  <AdTitle>Demo creative ${id}</AdTitle>
  <Impression id="imp"><![CDATA[${trackProto}://track.example.com/${id}/imp]]></Impression>
  <AdVerifications><Verification vendor="verify.example.com-omid"><JavaScriptResource apiFramework="omid" browserOptional="true"><![CDATA[https://verify.example.com/omid.js]]></JavaScriptResource></Verification></AdVerifications>
  <Creatives><Creative id="c${id}" adId="${id}"><UniversalAdId idRegistry="ad-id.org">DEMO${id}H</UniversalAdId><Linear>
    <Duration>${dur}</Duration>
    <TrackingEvents>${tracking(id, events, trackProto)}</TrackingEvents>
    <VideoClicks><ClickThrough><![CDATA[${click}]]></ClickThrough></VideoClicks>
    <MediaFiles>${media}${mezz}${interactive}</MediaFiles>
  </Linear></Creative></Creatives>
</InLine></Ad></VAST>`;

const mf = (w, h, kbps, file, extra = '') => `<MediaFile delivery="progressive" type="video/mp4" width="${w}" height="${h}" bitrate="${kbps}" codec="avc1.640028" scalable="true" maintainAspectRatio="true"${extra}><![CDATA[${M}${file}]]></MediaFile>`;

export const DEMO_RESPONSES = {
  // 1: a wrapper to a clean inline ad that meets the Hulu spec
  [AD + 'v4/p1']: { xml: wrapper('900001', 'https://cdn.example.com/inline/900001.xml') },
  'https://cdn.example.com/inline/900001.xml': { xml: inline({ id: '900001', dur: '00:00:30.000',
    media: mf(1920, 1080, 20000, 'brand30_1080.mp4') + mf(1280, 720, 8000, 'brand30_720.mp4') + mf(960, 540, 3000, 'brand30_540.mp4') + mf(640, 360, 1200, 'brand30_360.mp4'),
    mezz: `<Mezzanine delivery="progressive" type="video/quicktime" width="1920" height="1080" codec="apcn"><![CDATA[${M}brand30_mezz.mov]]></Mezzanine>` }) },
  // 2: VPAID + interactive only, no MP4
  [AD + 'v4/p2']: { xml: inline({ id: '900002', dur: '00:00:15.000',
    media: `<MediaFile delivery="progressive" type="application/javascript" apiFramework="VPAID" width="1920" height="1080"><![CDATA[${M}vpaid_unit.js]]></MediaFile>`,
    interactive: `<InteractiveCreativeFile type="text/html" apiFramework="SIMID"><![CDATA[${M}simid/index.html]]></InteractiveCreativeFile>` }) },
  // 3 and 6: low-res, wrong length, missing midpoint, http tracking
  [AD + 'v4/p3']: { xml: inline({ id: '900003', dur: '00:00:15.000', trackProto: 'http', events: ['start', 'firstQuartile', 'thirdQuartile', 'complete'],
    media: mf(1280, 720, 3000, 'cut15_720.mp4') + mf(640, 360, 800, 'cut15_360.mp4') }) },
  // 4: empty VAST (no ad)
  [AD + 'v4/p4']: { xml: `<?xml version="1.0" encoding="UTF-8"?><VAST version="4.2"><Error><![CDATA[${T}err?code=303]]></Error></VAST>` },
  // 5: the browser can't request it (CORS)
  'https://blocked.example.com/': { error: 'blocked' },
};
