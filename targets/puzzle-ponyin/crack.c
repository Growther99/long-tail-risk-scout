#define _GNU_SOURCE
#include <stdio.h>
#include <stdint.h>
#include <string.h>
#include <ctype.h>
#include <stdlib.h>
#include <pthread.h>
#include <time.h>
static const unsigned char buf[]={0xe0,0xca,0xe3,0xe5,0x48,0x38,0x29,0xa2,0x51,0x3b,0x42,0x23,0x5d,0x91,0x32,0x1b,0xa1,0x96,0x4c,0xf3,0xed,0x09,0x9f,0xca,0x06,0xbe,0x8d,0xba,0x89,0xb1,0x79,0x8c,0x52,0xb6,0x29,0xf5,0xf5,0xe0,0x2e,0x78,0x22,0x76,0x5d,0x6c,0x2f,0x48,0x8d,0xa1,0xd6,0x73,0x19,0x55,0x0e,0xf4,0x39,0xd8,0x80,0xb8,0xc3,0xd4,0xea,0x30,0xfd,0x80,0x46,0x5a,0x10,0x4f,0xc2,0xc4,0x2d,0x7b,0x06,0x69,0xe2,0xcd,0x69,0xe5,0xe7,0xba,0x1b,0x12,0xad,0x83,0xb4,0x71,0x25,0xee,0x5c,0xb7,0x59,0x80,0x1e,0x99,0x2f,0xee,0x31,0x3a,0xc0,0x83,0x28,0x38,0x76,0xaf,0x28,0xc0,0xac,0x72,0x8a,0xc7,0x50,0x39};
#define LEN (sizeof(buf))
static inline uint64_t mix(uint64_t z){z=(z^(z>>30))*0xbf58476d1ce4e5b9ULL;z=(z^(z>>27))*0x94d049bb133111ebULL;return z^(z>>31);}
// fast reject: first 16 bytes must be mostly printable letters/space
static int try_key(const char*k,int n,char*out){
 uint64_t rax=0xcbf29ce484222325ULL;
 for(int i=0;i<n;i++){rax^=(unsigned char)k[i];rax*=0x100000001b3ULL;}
 for(int i=0;i<10000;i++){rax+=0x9e3779b97f4a7c15ULL;rax=mix(rax);}
 int bad=0,sc=0;
 for(size_t i=0;i<LEN;i++){rax+=0x9e3779b97f4a7c15ULL;uint64_t r=mix(rax);unsigned char c=buf[i]^(r&0xff);out[i]=c;
   if(c==' ')sc+=3; else if((c>='a'&&c<='z')||(c>='A'&&c<='Z'))sc+=2; else if(c>='0'&&c<='9')sc+=1;
   else if(strchr(".,!?':;-_(){}[]@#$%&*+/=<>\"\n",c))sc+=0; else {sc-=10;bad++;}
   if(i==15 && bad>2) return -9999;
 }
 out[LEN]=0;
 // bonus common words
 const char*words[]={" the "," and "," you "," this "," that "," with "," for "," are "," not "," flag","key","congrats","password","secret","found","welcome","hello",NULL};
 char low[LEN+1]; for(size_t i=0;i<LEN;i++)low[i]=tolower((unsigned char)out[i]); low[LEN]=0;
 for(int i=0;words[i];i++) if(strstr(low,words[i])) sc+=50;
 return sc;
}
static volatile int found=0;
typedef struct{int id,nthreads,n; const char*cs; long long total; const char*prefix;} Job;
static void* brute_worker(void*a){Job*j=a; char key[16]={0},out[LEN+1]; int C=strlen(j->cs);
 int plen=strlen(j->prefix); memcpy(key,j->prefix,plen);
 for(long long t=j->id;t<j->total && !found;t+=j->nthreads){long long x=t;for(int i=j->n-1;i>=0;i--){key[plen+i]=j->cs[x%C];x/=C;}
  int s=try_key(key,plen+j->n,out); if(s>120){printf("HIT key=%s score=%d\n%s\n",key,s,out);fflush(stdout);found=1;}
 }
 return NULL;}
static char **dict=NULL; static long long ndict=0;
typedef struct{int id,nthreads;} DJob;
static void* dict_worker(void*a){DJob*j=a; char out[LEN+1];
 for(long long t=j->id;t<ndict && !found;t+=j->nthreads){int s=try_key(dict[t],strlen(dict[t]),out);
  if(s>120){printf("HIT key=%s score=%d\n%s\n",dict[t],s,out);fflush(stdout);found=1;}}
 return NULL;}
int main(int argc,char**argv){
 int nthreads=argc>1?atoi(argv[1]):4;
 struct timespec t0,t1; clock_gettime(CLOCK_MONOTONIC,&t0);
 if(argc>2 && strcmp(argv[2],"dict")==0){
   char line[256]; long long cap=1<<20; dict=malloc(cap*sizeof(char*));
   while(fgets(line,sizeof line,stdin)){line[strcspn(line,"\r\n")]=0; if(!line[0])continue;
     if(ndict>=cap){cap*=2;dict=realloc(dict,cap*sizeof(char*));} dict[ndict++]=strdup(line);}
   fprintf(stderr,"dict candidates=%lld threads=%d\n",ndict,nthreads);
   pthread_t th[64]; DJob jobs[64];
   for(int i=0;i<nthreads;i++){jobs[i]=(DJob){i,nthreads};pthread_create(&th[i],NULL,dict_worker,&jobs[i]);}
   for(int i=0;i<nthreads;i++)pthread_join(th[i],NULL);
 } else {
   int n=argc>2?atoi(argv[2]):5; const char*cs=argc>3?argv[3]:"abcdefghijklmnopqrstuvwxyz0123456789";
   long long total=1; for(int i=0;i<n;i++)total*=strlen(cs);
   fprintf(stderr,"brute n=%d charset=%s total=%lld threads=%d\n",n,cs,total,nthreads);
   pthread_t th[64]; Job jobs[64];
   for(int i=0;i<nthreads;i++){jobs[i]=(Job){i,nthreads,n,cs,total,argc>4?argv[4]:""};pthread_create(&th[i],NULL,brute_worker,&jobs[i]);}
   for(int i=0;i<nthreads;i++)pthread_join(th[i],NULL);
 }
 clock_gettime(CLOCK_MONOTONIC,&t1);
 fprintf(stderr,"elapsed=%.1fs found=%d\n",(t1.tv_sec-t0.tv_sec)+(t1.tv_nsec-t0.tv_nsec)/1e9,found);
 return found?0:1;
}
