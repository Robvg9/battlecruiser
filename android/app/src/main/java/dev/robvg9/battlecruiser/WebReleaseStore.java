package dev.robvg9.battlecruiser;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import org.json.JSONObject;
import java.io.*;
import java.net.URL;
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
    private static byte[] download(String file,int limit)throws IOException{
        if(!file.matches("[A-Za-z0-9._-]+"))throw new IOException("Ruta no permitida.");
        HttpsURLConnection c=(HttpsURLConnection)new URL(BASE+file).openConnection();
        c.setConnectTimeout(10000);c.setReadTimeout(15000);c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);c.setRequestProperty("Cache-Control","no-cache");
        try{
            if(c.getResponseCode()!=200)throw new IOException("Servidor de actualizaciones no disponible: "+c.getResponseCode());
            try(InputStream in=c.getInputStream()){return readLimited(in,limit);}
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
    synchronized String stageLatest()throws Exception{
        byte[] key;
        try(InputStream in=context.getAssets().open("update-public-key.der")){key=readLimited(in,8192);}
        byte[] envelope=download("latest.json",65536);
        JSONObject metadata=verifyMetadata(envelope,key);
        String version=metadata.getString("version"),hash=metadata.getString("sha256");
        if(!newer(version,prefs.getString("highest_version",currentVersion())))return null;
        byte[] packed=download(metadata.getString("file"),MAX_PACKAGE);
        return stageSignedBundle(envelope,key,packed);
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
