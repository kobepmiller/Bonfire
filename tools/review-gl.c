// Included by render-review.mjs. No NSApplication, webview or display surface.
#define GL_SILENCE_DEPRECATION
#include <OpenGL/OpenGL.h>
#include <OpenGL/gl3.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreText/CoreText.h>
#include <ImageIO/ImageIO.h>
#include <stdlib.h>
#include <stdio.h>

static CGContextRef g;
static CGColorSpaceRef rgb;
static void surface(unsigned char *pixels,int w,int h) {
  g=CGBitmapContextCreate(pixels,w,h,8,w*4,rgb,kCGImageAlphaPremultipliedLast);
  if(!g)exit(1);
}
static void glow(double radius,CGFloat *rgba){
  CGColorRef color=CGColorCreate(rgb,rgba);
  CGContextSetShadowWithColor(g,CGSizeZero,radius,color);
  CGColorRelease(color);
}
static void label(const char *s,const char *name,double size,double x,double y,int center,double maxWidth) {
  CFStringRef f=CFStringCreateWithCString(NULL,name,kCFStringEncodingUTF8);
  CTFontRef font=CTFontCreateWithName(f,size,NULL);
  const void *keys[]={kCTFontAttributeName,kCTForegroundColorFromContextAttributeName};
  const void *values[]={font,kCFBooleanTrue};
  CFDictionaryRef style=CFDictionaryCreate(NULL,keys,values,2,NULL,NULL);
  CFStringRef text=CFStringCreateWithCString(NULL,s,kCFStringEncodingUTF8);
  CFAttributedStringRef str=CFAttributedStringCreate(NULL,text,style);
  CTLineRef line=CTLineCreateWithAttributedString(str);
  double width=CTLineGetTypographicBounds(line,NULL,NULL,NULL);
  double scale=maxWidth>0&&width>maxWidth?maxWidth/width:1;
  if(center)x-=width*scale*.5;
  CGContextSaveGState(g);
  CGContextTranslateCTM(g,x,y+CTFontGetCapHeight(font)*.5);
  CGContextScaleCTM(g,scale,-1);
  CGContextSetTextMatrix(g,CGAffineTransformIdentity);
  CGContextSetTextPosition(g,0,0);
  CTLineDraw(line,g);
  CGContextRestoreGState(g);
  CFRelease(line);CFRelease(str);CFRelease(text);CFRelease(style);CFRelease(font);CFRelease(f);
}
static void gradient(double x,double y,double w,double h,CGFloat *colors,int n,double x0,double y0,double x1,double y1) {
  CGGradientRef fill=CGGradientCreateWithColorComponents(rgb,colors,NULL,n);
  CGContextSaveGState(g);
  if(w)CGContextClipToRect(g,CGRectMake(x,y,w,h));else CGContextClip(g);
  CGContextDrawLinearGradient(g,fill,CGPointMake(x0,y0),CGPointMake(x1,y1),3);
  CGContextRestoreGState(g);CGGradientRelease(fill);
}
static void save(const char *name,unsigned char *pixels,int w,int h) {
  CGContextRelease(g);
  for(int y=0;y<h/2;y++)for(int i=0;i<4*w;i++){
    unsigned char *a=pixels+4*w*y+i,*b=pixels+4*w*(h-y-1)+i;
    unsigned char tmp=*a;*a=*b;*b=tmp;
  }
  surface(pixels,w,h);
  CGImageRef img=CGBitmapContextCreateImage(g);
  CFURLRef url=CFURLCreateFromFileSystemRepresentation(NULL,(const UInt8*)name,strlen(name),false);
  CGImageDestinationRef dst=CGImageDestinationCreateWithURL(url,CFSTR("public.png"),1,NULL);
  CGImageDestinationAddImage(dst,img,NULL);
  if(!CGImageDestinationFinalize(dst))exit(1);
  CFRelease(dst);CFRelease(url);CGImageRelease(img);CGContextRelease(g);
}
static GLuint shaderProgram(const char *vs,const char *fs) {
  GLuint p=glCreateProgram();
  GLint ok;char log[8192];
  for(int i=0;i<2;i++){
    GLuint s=glCreateShader(i?GL_FRAGMENT_SHADER:GL_VERTEX_SHADER);
    glShaderSource(s,1,i?&fs:&vs,NULL);glCompileShader(s);
    glGetShaderiv(s,GL_COMPILE_STATUS,&ok);
    if(!ok){glGetShaderInfoLog(s,sizeof log,NULL,log);fprintf(stderr,"%s\n%s\n",log,i?fs:vs);exit(1);}
    glAttachShader(p,s);
  }
  glLinkProgram(p);glGetProgramiv(p,GL_LINK_STATUS,&ok);
  if(!ok){glGetProgramInfoLog(p,sizeof log,NULL,log);fprintf(stderr,"%s\n",log);exit(1);}
  return p;
}
static void loadData(GLenum target,const char *file,size_t n,GLenum hint){
  FILE *f=fopen(file,"rb");void *p=malloc(n);
  if(!f||fread(p,1,n,f)!=n)exit(1);
  fclose(f);glBufferData(target,n,p,hint);free(p);
}
int main(void){
  rgb=CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGLPixelFormatAttribute attrs[]={kCGLPFAOpenGLProfile,(CGLPixelFormatAttribute)0x4100,kCGLPFARendererID,(CGLPixelFormatAttribute)0x00020400,0};
  CGLPixelFormatObj pt;GLint n=0;CGLContextObj ctx;
  if(CGLChoosePixelFormat(attrs,&pt,&n)||!n||CGLCreateContext(pt,NULL,&ctx)||CGLSetCurrentContext(ctx)) {
    fprintf(stderr,"No offscreen CGL 4.1 software renderer available\n");return 1;
  }
  GLuint fbo,col,defaultVAO;
  glGenFramebuffers(1,&fbo);glBindFramebuffer(GL_FRAMEBUFFER,fbo);
  glGenRenderbuffers(1,&col);glBindRenderbuffer(GL_RENDERBUFFER,col);
  glRenderbufferStorage(GL_RENDERBUFFER,GL_RGBA8,W,H);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_RENDERBUFFER,col);
  glGenVertexArrays(1,&defaultVAO);glBindVertexArray(defaultVAO);
  unsigned char *pixels=malloc(W*H*4);
  // COMMANDS
  return 0;
}
