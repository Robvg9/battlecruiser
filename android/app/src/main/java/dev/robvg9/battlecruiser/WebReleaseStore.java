package dev.robvg9.battlecruiser;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import org.json.JSONObject;
import java.io.*;
import java.net.URL;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.Iterator;
import java.util.zip.GZIPInputStream;
import javax.net.ssl.HttpsURLConnection;

/** Updates web resources only. The application's private WebView storage is never cleared. */
final class WebReleaseStore {
    private static final String BASE="https://battlecruiser.robvg9.workers.dev/android-updates/";
    private static final int MAX_PACKAGE=30*1024*1024, MAX_EXPANDED=80*1024*1024;
    private final Context context;
    private final File root;
    private final SharedPreferences prefs;
    WebReleaseStore(Context c) {
        context=c.getApplicationContext();
        root=new File(context.getFilesDir(),"web-releases");
        prefs=context.getSharedPreferences("bc_web_release",Context.MODE_PRIVATE);
        String bundled=BuildConfig.BUNDLED_WEB_VERSION;
        if(newer(bundled,prefs.getString("active_version",bundled))){
            SharedPreferences.Editor e=prefs.edit().remove("active_dir").remove("active_version")
                .remove("previous_dir").remove("previous_version");
            if(!newer(prefs.getString("highest_version",bundled),bundled)) e.putString("highest_version",bundled);
            e.apply();
        }
    }
    String currentVersion(){return prefs.getString("active_version",BuildConfig.BUNDLED_WEB_VERSION);}
    File activeDirectory(){
        String name=prefs.getString("active_dir","");
        if(!name.matches("release-[0-9a-f]{64}"))return null;
        File dir=new File(root,name);
        return new File(dir,"index.html").isFile()?dir:null;
    }
    boolean configured(){
        try(InputStream in=context.getAssets().open("update-public-key.der")){return in.read()!=-1;}
        catch(IOException e){return false;}
    }
    private static byte[] readLimited(InputStream input,int limit)throws IOException{
        ByteArrayOutputStream out=new ByteArrayOutputStream();
        byte[] buffer=new byte[16384];int count,total=0;
        while((count=input.read(buffer))!=-1){total+=count;if(total>limit)throw new IOException("Paquete demasiado grande.");out.write(buffer,0,count);}
        return out.toByteArray();
    }
    // Retry only transport failures; integrity, TLS, invalid paths and permanent HTTP errors fail closed.
    private static final int DOWNLOAD_ATTEMPTS=3;
    private static final long DOWNLOAD_DEADLINE_NANOS=120_000_000_000L;
    interface DownloadAttempt { byte[] run() throws IOException; }
    interface RetryDelay { void waitFor(long millis) throws InterruptedException; }
    interface DownloadProgress { void onProgress(int downloadedBytes, int totalBytes); }
    static final class DownloadUnavailableException extends IOException {
        DownloadUnavailableException(IOException cause){super("Descarga interrumpida.",cause);}
    }
    private static final class TransientHttpException extends IOException {
        TransientHttpException(int status){super("Servidor temporalmente no disponible: "+status);}
    }
    static byte[] retryDownload(DownloadAttempt attempt,RetryDelay delay)throws IOException{
        for(int i=0;i<DOWNLOAD_ATTEMPTS;i++){
            if(Thread.currentThread().isInterrupted())throw new InterruptedIOException("Descarga cancelada.");
            try{return attempt.run();}
            catch(SocketTimeoutException|SocketException|UnknownHostException|EOFException|TransientHttpException e){
                if(i+1==DOWNLOAD_ATTEMPTS)throw new DownloadUnavailableException(e);
                try{delay.waitFor(1000L*(1L<<i));}
                catch(InterruptedException interrupted){
                    Thread.currentThread().interrupt();
                    throw new InterruptedIOException("Descarga cancelada.");
                }
            }
        }
        throw new AssertionError("Unreachable retry state");
    }
    private static byte[] download(String file,int limit,int expectedBytes)throws IOException{
        if(!file.matches("[A-Za-z0-9._-]+"))throw new IOException("Ruta no permitida.");
        return retryDownload(()->downloadOnce(file,limit,expectedBytes,null,null),Thread::sleep);
    }
    static int adaptiveBufferSize(long bytesPerSecond){
        if(bytesPerSecond>=512L*1024L)return 65536;
        if(bytesPerSecond>=128L*1024L)return 32768;
        return 16384;
    }
    private static byte[] downloadOnce(String file,int limit,int expectedBytes,File partial,DownloadProgress progress)throws IOException{
        long started=System.nanoTime();
        HttpsURLConnection c=(HttpsURLConnection)new URL(BASE+file).openConnection();
        c.setConnectTimeout(15000);c.setReadTimeout(30000);c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);c.setRequestProperty("Cache-Control","no-cache");
        c.setRequestProperty("Accept-Encoding","identity");
        try{
            long savedLength=partial!=null&&partial.isFile()?partial.length():0L;
            if(savedLength>expectedBytes&&expectedBytes>0){partial.delete();savedLength=0L;}
            int offset=partial!=null&&savedLength>0&&savedLength<expectedBytes?(int)savedLength:0;
            if(progress!=null)progress.onProgress(offset,expectedBytes);
            if(offset>0)c.setRequestProperty("Range","bytes="+offset+"-");
            int status=c.getResponseCode();
            if(status==416&&offset>0){partial.delete();throw new EOFException("El servidor rechazó el rango; se reanudará desde un archivo limpio.");}
            if(status==206&&offset>0){
                String range="bytes "+offset+"-"+(expectedBytes-1)+"/"+expectedBytes;
                if(!range.equals(c.getHeaderField("Content-Range"))){partial.delete();throw new IOException("Rango de descarga incorrecto.");}
            }else offset=0;
            if(status==408||status==429||status==500||status==502||status==503||status==504)throw new TransientHttpException(status);
            if(status!=200&&!(status==206&&offset>0))throw new IOException("Servidor de actualizaciones no disponible: "+status);
            int declared=c.getContentLength();
            if(declared>limit||(expectedBytes>0&&declared>expectedBytes))throw new IOException("Paquete demasiado grande.");
            if(expectedBytes>0&&declared>=0&&declared+offset<expectedBytes)throw new EOFException("Descarga incompleta.");
            try(InputStream in=c.getInputStream();
                OutputStream out=partial==null?new ByteArrayOutputStream():new FileOutputStream(partial,offset>0)){
                FileOutputStream durable=out instanceof FileOutputStream?(FileOutputStream)out:null;
                byte[] buffer=new byte[16384];int count,total=0,lastSync=0,sampleBytes=0;
                long sampleStarted=System.nanoTime();
                while((count=in.read(buffer))!=-1){
                    if(Thread.currentThread().isInterrupted())throw new InterruptedIOException("Descarga cancelada.");
                    if(System.nanoTime()-started>DOWNLOAD_DEADLINE_NANOS)throw new SocketTimeoutException("Tiempo de descarga agotado.");
                    total+=count;
                    if(total>limit||(expectedBytes>0&&total+offset>expectedBytes))throw new IOException("Paquete demasiado grande.");
                    out.write(buffer,0,count);
                    sampleBytes+=count;
                    if(sampleBytes>=262144){
                        long elapsed=Math.max(1L,System.nanoTime()-sampleStarted);
                        long throughput=(long)sampleBytes*1_000_000_000L/elapsed;
                        int nextBuffer=adaptiveBufferSize(throughput);
                        if(nextBuffer!=buffer.length)buffer=new byte[nextBuffer];
                        sampleBytes=0;sampleStarted=System.nanoTime();
                    }
                    if(durable!=null&&total-lastSync>=65536){out.flush();durable.getFD().sync();lastSync=total;}
                    if(progress!=null)progress.onProgress(offset+total,expectedBytes);
                }
                if((declared>=0&&total!=declared)||(expectedBytes>0&&total+offset!=expectedBytes))throw new EOFException("Descarga incompleta.");
                if(partial==null)return ((ByteArrayOutputStream)out).toByteArray();
                out.flush();
                if(durable!=null)durable.getFD().sync();
                try(InputStream saved=new FileInputStream(partial)){return readLimited(saved,expectedBytes);}
            }
        }finally{c.disconnect();}
    }
    static String sha(byte[] bytes)throws GeneralSecurityException{
        StringBuilder s=new StringBuilder();
        for(byte b:MessageDigest.getInstance("SHA-256").digest(bytes))s.append(String.format(java.util.Locale.ROOT,"%02x",b&255));
        return s.toString();
    }
    static JSONObject verifyMetadata(byte[] envelope,byte[] publicKey)throws Exception{
        JSONObject wrapper=new JSONObject(new String(envelope,StandardCharsets.UTF_8));
        byte[] payload=Base64.decode(wrapper.getString("metadata"),Base64.NO_WRAP);
        Signature verifier=Signature.getInstance("SHA256withRSA");
        verifier.initVerify(KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(publicKey)));
        verifier.update(payload);
        if(!verifier.verify(Base64.decode(wrapper.getString("signature"),Base64.NO_WRAP)))throw new SecurityException("Firma inválida.");
        JSONObject m=new JSONObject(new String(payload,StandardCharsets.UTF_8));
        if(m.getInt("protocol")!=1)throw new IOException("Se requiere una nueva APK.");
        if(!m.getString("version").matches("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}")||
           !m.getString("sha256").matches("[0-9a-f]{64}")||m.getInt("bytes")<1||m.getInt("bytes")>MAX_PACKAGE||
           !m.getString("file").equals("web-"+m.getString("sha256")+".json.gz"))throw new IOException("Metadatos inválidos.");
        return m;
    }
    static boolean newer(String next,String old){
        String[] a=next.split("\\."),b=old.split("\\.");
        if(a.length!=3||b.length!=3)return false;
        for(int i=0;i<3;i++){int d=Integer.compare(Integer.parseInt(a[i]),Integer.parseInt(b[i]));if(d!=0)return d>0;}
        return false;
    }
    static File checkedFile(File dir,String path)throws IOException{
        if(!path.matches("[A-Za-z0-9._/-]+")||path.startsWith("/")||path.endsWith("/"))throw new IOException("Ruta inválida.");
        for(String part:path.split("/",-1))if(part.isEmpty()||part.equals(".")||part.equals(".."))throw new IOException("Ruta inválida.");
        File f=new File(dir,path);
        if(!f.getCanonicalPath().startsWith(dir.getCanonicalPath()+File.separator))throw new IOException("Ruta fuera del paquete.");
        return f;
    }
    private static void deleteTree(File f){if(f.isDirectory()){File[] files=f.listFiles();if(files!=null)for(File child:files)deleteTree(child);}f.delete();}
    synchronized String stageLatest()throws Exception{return stageLatest(null);}
    synchronized String stageLatest(DownloadProgress progress)throws Exception{
        String alreadyStaged=stagedVersion();
        if(alreadyStaged!=null)return alreadyStaged;
        byte[] key;
        try(InputStream in=context.getAssets().open("update-public-key.der")){key=readLimited(in,8192);}
        byte[] envelope=download("latest.json",65536,0);
        JSONObject metadata=verifyMetadata(envelope,key);
        String version=metadata.getString("version"),hash=metadata.getString("sha256");
        if(!newer(version,prefs.getString("highest_version",currentVersion())))return null;
        String path=metadata.getString("file");
        int size=metadata.getInt("bytes");
        if(size<1||size>MAX_PACKAGE||!hash.matches("[0-9a-f]{64}")||!path.matches("[A-Za-z0-9._-]+"))throw new SecurityException("Paquete no válido.");
        File incoming=new File(root,"incoming");
        if(!incoming.isDirectory()&&!incoming.mkdirs())throw new IOException("No hay espacio persistente para preparar la actualización.");
        File partial=new File(incoming,"bc-"+hash+".part");
        byte[] packed=null;
        if(partial.isFile()&&partial.length()==size){
            try(InputStream saved=new FileInputStream(partial)){packed=readLimited(saved,MAX_PACKAGE);}
            if(!sha(packed).equals(hash)){partial.delete();packed=null;}
        }
        if(packed==null)packed=retryDownload(()->downloadOnce(path,MAX_PACKAGE,size,partial,progress),Thread::sleep);
        if(!sha(packed).equals(hash)){partial.delete();throw new SecurityException("La descarga no coincide con la huella SHA-256 firmada.");}
        String staged=stageSignedBundle(envelope,key,packed);
        partial.delete();
        return staged;
    }
    synchronized String stagedVersion(){
        String name=prefs.getString("staged_dir","");
        String version=prefs.getString("staged_version","");
        if(!name.matches("release-[0-9a-f]{64}")||!version.matches("[0-9]{1,5}\\.[0-9]{1,5}\\.[0-9]{1,5}"))return null;
        File staged=new File(new File(root,name),"index.html");
        return staged.isFile()&&newer(version,currentVersion())?version:null;
    }
    synchronized String stageSignedBundle(byte[] envelope,byte[] trustedKey,byte[] packed)throws Exception{
        JSONObject metadata=verifyMetadata(envelope,trustedKey);
        String version=metadata.getString("version"),hash=metadata.getString("sha256");
        if(!newer(version,prefs.getString("highest_version",currentVersion())))return null;
        if(packed.length!=metadata.getInt("bytes")||!sha(packed).equals(hash))throw new SecurityException("Paquete alterado.");
        return stageBundle(version,hash,packed);
    }
    private String stageBundle(String version,String hash,byte[] packed)throws Exception{
        JSONObject bundle;
        try(GZIPInputStream in=new GZIPInputStream(new ByteArrayInputStream(packed))){
            bundle=new JSONObject(new String(readLimited(in,MAX_EXPANDED),StandardCharsets.UTF_8));
        }
        if(!version.equals(bundle.getString("version")))throw new IOException("Versiones incompatibles.");
        JSONObject files=bundle.getJSONObject("files");
        if(files.length()<100||files.length()>1000)throw new IOException("Paquete incompleto.");
        for(String required:new String[]{"index.html","app.js","style.css","vendor/supabase.js","js/auth.js"})if(!files.has(required))throw new IOException("Falta "+required);
        if(!root.exists()&&!root.mkdirs())throw new IOException("No hay almacenamiento disponible.");
        File temp=new File(root,"staging-"+hash),finalDir=new File(root,"release-"+hash);
        deleteTree(temp);if(!temp.mkdirs())throw new IOException("No se pudo preparar la descarga.");
        try{
            long total=0;
            Iterator<String> names=files.keys();
            while(names.hasNext()){
                String path=names.next();File f=checkedFile(temp,path);
                byte[] bytes=Base64.decode(files.getString(path),Base64.NO_WRAP);
                total+=bytes.length;if(total>MAX_EXPANDED)throw new IOException("Paquete demasiado grande.");
                File parent=f.getParentFile();if(!parent.exists()&&!parent.mkdirs())throw new IOException("No se pudo crear directorio.");
                try(FileOutputStream out=new FileOutputStream(f)){out.write(bytes);out.getFD().sync();}
            }
            String app,html;
            try(InputStream in=new FileInputStream(new File(temp,"app.js"))){app=new String(readLimited(in,4*1024*1024),StandardCharsets.UTF_8);}
            try(InputStream in=new FileInputStream(new File(temp,"index.html"))){html=new String(readLimited(in,4*1024*1024),StandardCharsets.UTF_8);}
            if(!app.contains("const VERSION=\""+version+"\"")||!html.contains("vendor/supabase.js"))throw new IOException("Recursos no alineados.");
            if(finalDir.exists())deleteTree(finalDir);
            if(!temp.renameTo(finalDir))throw new IOException("No se pudo finalizar la descarga.");
            if(!prefs.edit().putString("staged_dir",finalDir.getName()).putString("staged_version",version).commit())throw new IOException("No se pudo guardar actualización.");
            return version;
        }finally{deleteTree(temp);}
    }
    synchronized boolean activateStaged(){
        String name=prefs.getString("staged_dir",""),version=prefs.getString("staged_version","");
        if(!name.matches("release-[0-9a-f]{64}")||!new File(new File(root,name),"index.html").isFile()||!newer(version,currentVersion()))return false;
        return prefs.edit().putString("previous_dir",prefs.getString("active_dir",""))
            .putString("previous_version",currentVersion()).putString("active_dir",name)
            .putString("active_version",version).putString("highest_version",version)
            .remove("staged_dir").remove("staged_version").commit();
    }
    synchronized boolean hasPrevious(){return !prefs.getString("previous_version","").isEmpty();}
    synchronized boolean rollback(){
        String previous=prefs.getString("previous_version","");
        if(previous.isEmpty())return false;
        return prefs.edit().putString("active_dir",prefs.getString("previous_dir",""))
            .putString("active_version",previous).remove("previous_dir").remove("previous_version").commit();
    }
}
