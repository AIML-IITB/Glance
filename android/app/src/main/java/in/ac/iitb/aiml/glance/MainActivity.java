package in.ac.iitb.aiml.glance;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // The WebView scales all text by the phone's font size setting, so a larger system font made the whole app
        // look zoomed in (icons stayed the same, text did not). The layout already sizes its own type.
        WebView webView = getBridge().getWebView();
        if (webView != null) webView.getSettings().setTextZoom(100);
    }
}
