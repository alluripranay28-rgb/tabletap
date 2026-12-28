package com.tabletap.business;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.Closeable;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name="TableTapPrinter", permissions={
    @Permission(alias="bluetooth", strings={Manifest.permission.BLUETOOTH_CONNECT})
})
public class TableTapPrinterPlugin extends Plugin {
    private static final UUID SPP=UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final ExecutorService jobs=Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService timers=Executors.newSingleThreadScheduledExecutor();
    private final AtomicBoolean busy=new AtomicBoolean();
    private boolean permitted(){return Build.VERSION.SDK_INT<31 || getPermissionState("bluetooth")==PermissionState.GRANTED;}
    @PluginMethod public void paired(PluginCall call){
        if(!permitted()){requestPermissionForAlias("bluetooth",call,"pairedPermission");return;}
        list(call);
    }
    @PermissionCallback private void pairedPermission(PluginCall call){
        if(!permitted()){call.reject("Nearby devices permission is required");return;} list(call);
    }
    private void list(PluginCall call){
        try {
            BluetoothAdapter a=BluetoothAdapter.getDefaultAdapter();
            if(a==null||!a.isEnabled()){call.reject("Turn Bluetooth on and pair the printer in Android Settings");return;}
            JSArray devices=new JSArray();
            for(BluetoothDevice d:a.getBondedDevices()){
                JSObject p=new JSObject();p.put("name",d.getName());p.put("address",d.getAddress());devices.put(p);
            }
            JSObject result=new JSObject();result.put("devices",devices);call.resolve(result);
        }catch(Exception e){call.reject("Cannot read paired Bluetooth devices");}
    }
    // Only private IPv4 addresses and the standard raw print port. No DNS or arbitrary ports.
    static boolean privateIp(String ip){
        if(ip==null || !ip.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}"))return false;
        String[] parts=ip.split("\\.");int[] p=new int[4];
        for(int i=0;i<4;i++){p[i]=Integer.parseInt(parts[i]);if(p[i]>255)return false;}
        return p[0]==10 || (p[0]==172&&p[1]>=16&&p[1]<=31) || (p[0]==192&&p[1]==168);
    }
    @PluginMethod public void print(PluginCall call){
        String transport=call.getString("transport",""),address=call.getString("address",""),text=call.getString("text","");
        int width=call.getInt("width",384);
        if((width!=384&&width!=576)||text.trim().isEmpty()||text.length()>18000){call.reject("Invalid or oversized receipt");return;}
        if("bluetooth".equals(transport)){
            if(!permitted()){call.reject("Select the paired printer again to grant Nearby devices permission");return;}
            if(!BluetoothAdapter.checkBluetoothAddress(address)){call.reject("Invalid Bluetooth address");return;}
        }else if(!"wifi".equals(transport)||!privateIp(address)){call.reject("Use a private printer IPv4 address (port 9100)");return;}
        if(!busy.compareAndSet(false,true)){call.reject("Another print is in progress");return;}
        jobs.execute(()->{
            Closeable connection=null;ScheduledFuture<?> timeout=null;
            boolean writing=false;
            try {
                // Layout first; local Android fonts render currency and supported Indic text.
                TextPaint paint=new TextPaint(android.graphics.Paint.ANTI_ALIAS_FLAG);
                paint.setColor(Color.BLACK);paint.setTextSize(width==384?24:28);paint.setTypeface(Typeface.SANS_SERIF);
                StaticLayout layout=StaticLayout.Builder.obtain(text,0,text.length(),paint,width-16)
                    .setAlignment(Layout.Alignment.ALIGN_NORMAL).setLineSpacing(3,1).build();
                if(layout.getHeight()>16000)throw new IllegalArgumentException("Receipt too long");
                OutputStream out;
                if("bluetooth".equals(transport)){
                    BluetoothAdapter a=BluetoothAdapter.getDefaultAdapter();
                    if(a==null||!a.isEnabled())throw new IllegalStateException("Bluetooth is off");
                    BluetoothDevice d=a.getRemoteDevice(address);
                    if(d.getBondState()!=BluetoothDevice.BOND_BONDED)throw new IllegalStateException("Printer is not paired");
                    BluetoothSocket socket=d.createRfcommSocketToServiceRecord(SPP);connection=socket;
                    timeout=timers.schedule(()->close(socket),25,TimeUnit.SECONDS);
                    socket.connect();out=socket.getOutputStream();
                }else{
                    Socket socket=new Socket();connection=socket;
                    timeout=timers.schedule(()->close(socket),25,TimeUnit.SECONDS);
                    socket.connect(new InetSocketAddress(address,9100),5000);out=socket.getOutputStream();
                }
                writing=true;out.write(new byte[]{27,64});
                for(int top=0;top<layout.getHeight();top+=128){
                    int h=Math.min(128,layout.getHeight()-top);Bitmap b=Bitmap.createBitmap(width,h,Bitmap.Config.ARGB_8888);
                    try{
                        Canvas canvas=new Canvas(b);canvas.drawColor(Color.WHITE);canvas.translate(8,-top);layout.draw(canvas);
                        int stride=width/8;byte[] data=new byte[stride*h];
                        int[] row=new int[width];
                        for(int y=0;y<h;y++){
                            b.getPixels(row,0,width,0,y,width,1);
                            for(int x=0;x<width;x++){
                                int pixel=row[x],luma=(Color.red(pixel)*30+Color.green(pixel)*59+Color.blue(pixel)*11)/100;
                                if(luma<160)data[y*stride+x/8]|=(byte)(128>>(x%8));
                            }
                        }
                        out.write(new byte[]{29,118,48,0,(byte)(stride&255),(byte)(stride>>8),(byte)(h&255),(byte)(h>>8)});
                        out.write(data);
                    }finally{b.recycle();}
                }
                out.write(new byte[]{10,10,10});out.flush();
                JSObject result=new JSObject();result.put("sent",true);call.resolve(result);
            }catch(Exception e){call.reject(writing?"Print interrupted. Check the paper before retrying.":"Cannot connect to printer. Check power, pairing and network.");}
            finally{if(timeout!=null)timeout.cancel(false);close(connection);busy.set(false);}
        });
    }
    private static void close(Closeable c){if(c!=null)try{c.close();}catch(Exception ignored){}}
}
