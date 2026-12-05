#include <assert.h>
#include <math.h>
#include <stdio.h>
#include "MicroduckMicTick.h"
#include "MicroduckRangeTick.h"
#include "MicroduckSingerTick.h"

static void check_sensors(void) {
  MicroduckRangeTickState range={0};
  range.rangeLimit=4;
  MicroduckRangeTick_startup(&range);
  MicroduckRangeTick_recalibrate(&range);
  for(int frame=0;frame<2;frame++){
    for(int i=0;i<64;i++){
      range.slant[i]=((i+frame)%4==0)?-1:((i+frame)%4==1)?.5f:((i+frame)%4==2)?4:4.5f;
      range.gaussian[i]=0;
    }
    MicroduckRangeTick_dostep(&range);
    assert(!range.rumoca_galec_error_signal_status);
    for(int i=0;i<64;i++){
      int valid=range.slant[i]>=0&&range.slant[i]<=4;
      assert(range.zoneStatus[i]==(valid?5:255));
      assert(range.distanceMm[i]==(valid?range.slant[i]*1000:0));
    }
  }
  for(int duration=12;duration<=13;duration++){
    MicroduckMicTickState mic={0};
    MicroduckMicTick_startup(&mic);
    MicroduckMicTick_recalibrate(&mic);
    assert(fabsf(mic.next[0]-.003f)<1e-6);
    for(int i=0;i<duration+3;i++){
      mic.rms=i<duration?.10f:0;
      MicroduckMicTick_dostep(&mic);
      assert(!mic.rumoca_galec_error_signal_status);
      assert(mic.eventCode==(i==duration+2?(duration==12?1:2):0));
    }
    assert(mic.next[1]==0 && mic.next[3]==31);
  }
  puts("eFMI Production Code passed microphone 12/13-frame boundary, cooldown and two 64-zone scans.");
}

static void check_singalong(void) {
  const float profiles[2][12]={
    {6.35f,2.23f,3.48f,2.33f,4.38f,4.09f,2.52f,5.19f,2.39f,3.66f,2.29f,2.88f},
    {6.33f,2.68f,3.52f,5.38f,2.60f,3.53f,2.54f,4.75f,3.98f,2.69f,3.34f,3.17f}};
  for(int minor=0;minor<2;minor++)for(int key=0;key<12;key++){
    MicroduckSingerTickState state={0};
    MicroduckSingerTick_startup(&state);MicroduckSingerTick_recalibrate(&state);
    for(int j=0;j<12;j++)state.pitchEnergy[(j+key)%12+12*(j%5)]=profiles[minor][j];
    state.rms=.1f;
    for(int i=0;i<65;i++){MicroduckSingerTick_dostep(&state);assert(!state.rumoca_galec_error_signal_status);}
    assert(state.tonic==key&&state.minor==minor);
    assert(fabsf(state.correlation-1)<2e-5&&fabsf(state.level-.3f)<1e-5);
    assert((int)state.voicing[0]%12==key);
    assert((int)state.voicing[2]%12==(key+(minor?3:4))%12);
    for(int i=1;i<4;i++)assert(state.voicing[i]>state.voicing[i-1]);
    state.rms=0;MicroduckSingerTick_dostep(&state);assert(state.level==0);
  }
  puts("eFMI Production Code passed 24 keys, four-part voicings and silence.");
}

int main(void) {
  check_sensors();
  check_singalong();
  return 0;
}
